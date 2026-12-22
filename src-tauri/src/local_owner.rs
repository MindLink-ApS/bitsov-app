//! Gated local first-run ceremony. Credentials remain in the host; only the
//! one-shot recovery phrase response crosses IPC to the dedicated screen.
use super::*;
use zeroize::Zeroizing;

#[cfg(all(test, unix, feature = "local-owner-ceremony"))]
#[path = "local_owner/process_tests.rs"]
mod process_tests;

#[cfg(all(test, unix, feature = "local-owner-ceremony"))]
#[path = "local_owner/config_tests.rs"]
mod config_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    pub(super) fn mock(
        replies: Vec<(&'static str, u16, String)>,
    ) -> (NodeState, std::thread::JoinHandle<()>) {
        let (state, server, _) = mock_recording(replies);
        (state, server)
    }
    /// `mock`, also keeping each request body the node received, in order.
    pub(super) fn mock_recording(
        replies: Vec<(&'static str, u16, String)>,
    ) -> (NodeState, std::thread::JoinHandle<()>, Arc<Mutex<Vec<String>>>) {
        let bodies = Arc::new(Mutex::new(Vec::new()));
        let received = bodies.clone();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let state = NodeState::for_api(format!(
            "http://127.0.0.1:{}/api/v1",
            listener.local_addr().unwrap().port()
        ));
        state.owner.active.store(true, Ordering::SeqCst);
        *state.auth.lock().unwrap() = AuthMode::Paired(PairedSession {
            client_id: "client".into(),
            scopes: vec!["identity".into()],
            token: "test".into(),
            expires_at: i64::MAX,
        });
        *state.token.lock().unwrap() = Some("test".into());
        let thread = std::thread::spawn(move || {
            for (path, status, body) in replies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut bytes = Vec::new();
                loop {
                    let mut chunk = [0; 4096];
                    let n = stream.read(&mut chunk).unwrap();
                    if n == 0 {
                        break;
                    }
                    bytes.extend_from_slice(&chunk[..n]);
                    if let Some(end) = bytes.windows(4).position(|b| b == b"\r\n\r\n") {
                        let headers = String::from_utf8_lossy(&bytes[..end]);
                        let len = headers
                            .lines()
                            .find_map(|line| {
                                line.to_ascii_lowercase()
                                    .strip_prefix("content-length: ")
                                    .and_then(|v| v.parse::<usize>().ok())
                            })
                            .unwrap_or(0);
                        if bytes.len() >= end + 4 + len {
                            break;
                        }
                    }
                }
                let request = String::from_utf8_lossy(&bytes);
                received.lock().unwrap().push(request.split("\r\n\r\n").nth(1).unwrap_or("").to_string());
                assert!(
                    request.starts_with(path),
                    "unexpected route: {}",
                    request.lines().next().unwrap()
                );
                if path.starts_with("POST /api/v1/identity/finalize") {
                    let body: serde_json::Value =
                        serde_json::from_str(request.split("\r\n\r\n").nth(1).unwrap()).unwrap();
                    // A Mac without Touch ID finalizes with no device at all.
                    let device = body.get("device").is_some();
                    assert_eq!(body.as_object().unwrap().len(), if device { 3 } else { 2 });
                    assert_eq!(
                        body["backup_words"],
                        serde_json::json!(["abandon", "above", "abuse"])
                    );
                    assert!(body.get("password").is_none());
                    assert!(body.get("mnemonic").is_none());
                    if device {
                        assert_eq!(body["device"]["proof"], "mock-der-proof");
                    }
                }
                write!(stream, "HTTP/1.1 {status} Reply\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            }
        });
        (state, thread, bodies)
    }
    fn open(pending: bool) -> String {
        serde_json::json!({"state":"bootstrap", "local_owner":{"available":true,"enroll_device":true,"pending":pending}}).to_string()
    }
    fn phrase() -> String {
        serde_json::json!({"ceremony_id":"a".repeat(32), "node_id":"b".repeat(64), "mnemonic":"abandon ability able about above absent absorb abstract absurd abuse access accident", "backup_check":[0,4,9], "expires_at":9999999999i64}).to_string()
    }
    #[test]
    fn runtime_default_is_on_and_only_an_explicit_off_disables_it() {
        // No variable at all: the person never opened a terminal. Setup runs in the app.
        assert!(runtime_opt_in(None));
        for on in ["1", "", "yes", "true", "on"] {
            assert!(runtime_opt_in(Some(on)), "{on:?}");
        }
        for off in ["0", "off", "OFF", " false ", "no"] {
            assert!(!runtime_opt_in(Some(off)), "{off:?}");
        }
    }
    #[test]
    fn a_build_with_the_ceremony_runs_it_without_any_variable() {
        for debug in [false, true] {
            for dev in [false, true] {
                assert!(gate(true, runtime_opt_in(None), dev, debug));
                assert!(!gate(true, runtime_opt_in(Some("0")), dev, debug));
                assert!(!gate(false, runtime_opt_in(None), dev, debug));
            }
        }
    }
    fn no_device_open() -> String {
        serde_json::json!({"state":"bootstrap", "local_owner":{"available":true,"enroll_device":false,"pending":false}}).to_string()
    }
    #[tokio::test]
    async fn create_checks_touch_id_before_any_phrase_is_made() {
        // Touch ID went away after the node started for an owner device (for
        // example, it is locked out). Nothing listens on port 1: the check must
        // refuse before any request, so no recovery words are ever shown.
        let state = NodeState::for_api("http://127.0.0.1:1/api/v1");
        state.owner.active.store(true, Ordering::SeqCst);
        *state.owner.test_touch_id.lock().unwrap() = Some(false);
        let error = create(&state).await.unwrap_err();
        assert!(error.contains("Touch ID is not available on this Mac right now"), "{error}");
        assert!(error.contains("nothing was created"), "{error}");
        assert!(!error.to_lowercase().contains("seed"));
        assert!(state.owner.pending.lock().unwrap().is_none());
    }
    #[tokio::test]
    async fn without_touch_id_the_words_are_shown_and_finalize_sends_no_device() {
        let (state, server, bodies) = mock_recording(vec![
            ("GET /api/v1/bootstrap/state", 200, no_device_open()),
            ("POST /api/v1/identity/create-pending", 200, phrase()),
            (
                "POST /api/v1/identity/finalize",
                200,
                serde_json::json!({"node_id":"b".repeat(64),"restart_required":true,"device_key_id":null}).to_string(),
            ),
        ]);
        // The node started without device enrollment because this Mac had no Touch ID.
        state.owner.no_touch_id.store(true, Ordering::SeqCst);
        *state.owner.test_touch_id.lock().unwrap() = Some(false);
        let pending = create(&state).await.unwrap();
        assert_eq!(pending.mnemonic.split_whitespace().count(), 12);
        let mut metadata = metadata(&pending).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let words = ["abandon", "above", "abuse"].map(|s| Zeroizing::new(s.to_string()));
        submit(&state, dir.path(), &mut metadata, None, &words).await.unwrap();
        server.join().unwrap();
        let finalize: serde_json::Value =
            serde_json::from_str(&bodies.lock().unwrap()[2]).unwrap();
        assert!(finalize.get("device").is_none(), "{finalize}");
        assert_eq!(finalize["backup_words"], serde_json::json!(["abandon", "above", "abuse"]));
    }
    #[tokio::test]
    async fn the_node_must_match_this_macs_touch_id_choice() {
        // Started without Touch ID enrollment, but the node asks for a device.
        let (state, server) = mock(vec![("GET /api/v1/bootstrap/state", 200, open(false))]);
        state.owner.no_touch_id.store(true, Ordering::SeqCst);
        assert!(create(&state).await.unwrap_err().contains("not accepting"));
        server.join().unwrap();
        // Started for Touch ID, but the node does not enroll a device.
        let (state, server) = mock(vec![("GET /api/v1/bootstrap/state", 200, no_device_open())]);
        assert!(create(&state).await.unwrap_err().contains("not accepting"));
        server.join().unwrap();
    }
    fn restorable(pending: bool) -> String {
        serde_json::json!({"state":"bootstrap", "can_restore":true, "local_owner":{"available":true,"enroll_device":true,"pending":pending}}).to_string()
    }
    #[tokio::test]
    async fn restore_with_owner_mode_on_hands_the_phrase_to_the_node_once() {
        let (state, server, bodies) = mock_recording(vec![
            ("GET /api/v1/bootstrap/state", 200, restorable(true)),
            ("DELETE /api/v1/identity/pending/current", 204, String::new()),
            (
                "POST /api/v1/identity/restore",
                200,
                serde_json::json!({"node_id":"b".repeat(64),"restart_required":true}).to_string(),
            ),
        ]);
        *state.owner.pending.lock().unwrap() = Some(Metadata {
            ceremony_id: "a".repeat(32),
            node_id: "c".repeat(64),
            submitted: false,
        });
        let phrase = Zeroizing::new("abandon ability able about above absent absorb abstract absurd abuse access accident".to_string());
        assert_eq!(restore_request(&state, &phrase).await.unwrap(), "b".repeat(64));
        server.join().unwrap();
        // The phrase went to the node once, alone, and the app kept none of it.
        let sent: serde_json::Value = serde_json::from_str(&bodies.lock().unwrap()[2]).unwrap();
        assert_eq!(sent, serde_json::json!({"mnemonic": phrase.as_str()}));
        assert!(state.owner.pending.lock().unwrap().is_none());
    }
    #[tokio::test]
    async fn restore_refusals_name_the_next_step_and_never_echo_words() {
        let (state, server) = mock(vec![
            ("GET /api/v1/bootstrap/state", 200, restorable(false)),
            ("POST /api/v1/identity/restore", 400, "invalid mnemonic: abandon ability is not valid".into()),
        ]);
        let phrase = Zeroizing::new("abandon ability able about above absent absorb abstract absurd abuse access accident".to_string());
        let error = restore_request(&state, &phrase).await.unwrap_err();
        assert!(error.contains("recovery phrase was not accepted"), "{error}");
        assert!(error.contains("Nothing was restored"), "{error}");
        assert!(!error.contains("abandon"));
        server.join().unwrap();
        // A node that already has an identity, or offers no restore: nothing is sent.
        for reply in [
            serde_json::json!({"state":"initialized", "can_restore":false, "local_owner":{"available":false,"enroll_device":false,"pending":false}}),
            serde_json::json!({"state":"bootstrap", "can_restore":false, "local_owner":{"available":true,"enroll_device":true,"pending":false}}),
        ] {
            let (state, server) = mock(vec![("GET /api/v1/bootstrap/state", 200, reply.to_string())]);
            assert!(restore_request(&state, &phrase).await.unwrap_err().contains("Nothing was restored"));
            server.join().unwrap();
        }
    }
    #[test]
    fn bundled_rc9_requires_both_build_and_runtime_opt_in() {
        for debug in [false, true] {
            for dev in [false, true] {
                assert!(gate(true, true, dev, debug));
                assert!(!gate(false, true, dev, debug));
                assert!(!gate(true, false, dev, debug));
            }
        }
    }
    #[tokio::test]
    async fn orphan_is_cancelled_before_a_new_phrase_and_only_metadata_is_retained() {
        let (state, server) = mock(vec![
            ("GET /api/v1/bootstrap/state", 200, open(true)),
            (
                "DELETE /api/v1/identity/pending/current",
                204,
                String::new(),
            ),
            ("POST /api/v1/identity/create-pending", 200, phrase()),
        ]);
        let reply = create(&state).await.unwrap();
        assert!(reply.mnemonic.starts_with("abandon"));
        assert!(
            !serde_json::to_string(&*state.owner.pending.lock().unwrap())
                .unwrap()
                .contains("abandon")
        );
        server.join().unwrap();
    }
    #[tokio::test]
    async fn cancel_refusal_keeps_metadata_and_does_not_echo_arbitrary_secrets() {
        let (state, server) = mock(vec![(
            "DELETE /api/v1/identity/pending/current",
            409,
            r#"{"error":"abandon password-secret","reason":"ceremony_in_progress"}"#.into(),
        )]);
        *state.owner.pending.lock().unwrap() = Some(Metadata {
            ceremony_id: "a".repeat(32),
            node_id: "b".repeat(64),
            submitted: false,
        });
        let err = cancel(&state, None).await.unwrap_err();
        assert!(err.contains("ceremony_in_progress"));
        assert!(!err.contains("abandon"));
        assert!(!err.contains("password-secret"));
        assert!(state.owner.pending.lock().unwrap().is_some());
        server.join().unwrap();
    }
    #[tokio::test]
    async fn a_late_cancel_is_bound_to_its_original_ceremony() {
        let (state, server) = mock(vec![(
            "DELETE /api/v1/identity/pending/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            410,
            "ceremony_lost".into(),
        )]);
        *state.owner.pending.lock().unwrap() = Some(Metadata {
            ceremony_id: "b".repeat(32),
            node_id: "c".repeat(64),
            submitted: false,
        });
        assert!(cancel(&state, Some(&"a".repeat(32)))
            .await
            .unwrap_err()
            .contains("ceremony_lost"));
        assert_eq!(
            state
                .owner
                .pending
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .ceremony_id,
            "b".repeat(32)
        );
        server.join().unwrap();
        assert!(cancel(&state, Some("../finalize"))
            .await
            .unwrap_err()
            .contains("Invalid ceremony id"));
    }

    #[tokio::test]
    async fn off_and_remote_make_no_requests() {
        let state = NodeState::for_api("http://127.0.0.1:1/api/v1");
        assert!(create(&state).await.unwrap_err().contains("disabled"));
        state.owner.active.store(true, Ordering::SeqCst);
        state.remote_mode.store(true, Ordering::SeqCst);
        assert!(cancel(&state, None).await.unwrap_err().contains("This Mac"));
    }
}

// Deliberate release lock. Update only together with the verified sidecar pin.
pub const BUNDLED_NODE_SUPPORTS_LOCAL_OWNER: bool = true;
// Update only together with a verified sidecar pin that supports init --network.
pub const BUNDLED_NODE_SUPPORTS_INIT_NETWORK: bool = true;
fn gate(build: bool, runtime: bool, dev_sidecar: bool, debug: bool) -> bool {
    build && runtime && (BUNDLED_NODE_SUPPORTS_LOCAL_OWNER || (debug && dev_sidecar))
}
/// A build with the ceremony runs it by default: a person setting up this Mac
/// must never need a terminal to set a variable first. Only an explicit "off"
/// value keeps the older first-run path (developer use).
fn runtime_opt_in(value: Option<&str>) -> bool {
    !matches!(
        value.map(|v| v.trim().to_ascii_lowercase()).as_deref(),
        Some("0" | "off" | "false" | "no")
    )
}
/// `enabled` for the app-run node of this state.
pub fn enabled_for(state: &NodeState, dev_sidecar: bool) -> bool {
    #[cfg(test)]
    if state.owner.test_older_first_run.load(Ordering::SeqCst) {
        return false;
    }
    let _ = state;
    enabled(dev_sidecar)
}
pub fn enabled(dev_sidecar: bool) -> bool {
    let runtime = std::env::var("BITSOV_LOCAL_OWNER_CEREMONY").ok();
    cfg!(target_os = "macos")
        && gate(
            cfg!(feature = "local-owner-ceremony"),
            runtime_opt_in(runtime.as_deref()),
            dev_sidecar,
            cfg!(debug_assertions),
        )
}
/// Shown when this Mac was set up without Touch ID approvals.
pub const NO_TOUCH_ID_NOTE: &str = "This Mac has no Touch ID that BitSov can use, so it cannot approve spending. Your recovery phrase still controls your identity.";
/// Shown after an in-app restore: the node has the identity, but this Mac was
/// not enrolled for approvals (a restore enrolls no device).
pub const RESTORED_NOTE: &str = "Your identity was restored from its recovery phrase. Touch ID approvals are not set up on this Mac, so it cannot approve spending.";
const TOUCH_ID_GONE: &str = "Touch ID is not available on this Mac right now, so setup did not start and nothing was created. Turn on Touch ID, or quit and reopen BitSov to set up this Mac without Touch ID approvals.";
const RESTORE_REFUSED: &str = "The recovery phrase was not accepted. Check that it has all 12 or 24 words, spelled right and in order. Nothing was restored.";
const RESTORE_CLOSED: &str = "This node is not accepting a restore. Nothing was restored.";

/// Whether this Mac can approve with Touch ID right now. Tests never ask the
/// system (and never reach the Keychain): they set `test_touch_id`.
pub fn touch_id_available(state: &NodeState) -> bool {
    #[cfg(test)]
    return state.owner.test_touch_id.lock().unwrap().unwrap_or(true);
    #[cfg(not(test))]
    device_available(state)
}
/// The startup warning for an owner Mac whose device check failed. A Mac with
/// no usable Touch ID gets the plain reason instead of an enrollment error.
pub fn device_warning(state: &NodeState, error: String) -> String {
    if touch_id_available(state) { error } else { NO_TOUCH_ID_NOTE.into() }
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Approvals {
    TouchId,
    NoTouchId,
    Restored,
}

#[derive(Default)]
pub struct OwnerState {
    pub active: AtomicBool,
    pub warning: Mutex<Option<String>>,
    operation: tokio::sync::Mutex<()>,
    pending: Mutex<Option<Metadata>>,
    #[cfg(test)]
    test_completion_dependencies: AtomicBool,
    /// Tests of the older first-run `init` path pin it here, so they never
    /// reach the owner setup (and its Keychain) now that it is on by default.
    #[cfg(test)]
    pub test_older_first_run: AtomicBool,
    /// This launch's node runs the setup without enrolling this Mac.
    pub no_touch_id: AtomicBool,
    #[cfg(test)]
    pub test_touch_id: Mutex<Option<bool>>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Metadata {
    ceremony_id: String,
    node_id: String,
    submitted: bool,
}
#[derive(Serialize, Deserialize)]
pub struct Pending {
    ceremony_id: String,
    node_id: String,
    mnemonic: Zeroizing<String>,
    backup_check: [usize; 3],
    expires_at: i64,
}
impl std::fmt::Debug for Pending {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Pending { redacted }")
    }
}
#[derive(Deserialize)]
struct Bootstrap {
    state: String,
    #[serde(default)]
    can_restore: bool,
    local_owner: Availability,
}
#[derive(Deserialize)]
struct Availability {
    available: bool,
    enroll_device: bool,
    pending: bool,
}

fn guard(state: &NodeState) -> Result<(), String> {
    if !state.owner.active.load(Ordering::SeqCst) {
        return Err("Local owner setup is disabled for this build or node.".into());
    }
    if state.remote_mode.load(Ordering::SeqCst) || state.external_node.lock().unwrap().is_some() {
        return Err("Local owner setup is only available for the app-run node on This Mac.".into());
    }
    Ok(())
}
fn refusal(status: reqwest::StatusCode, text: &str) -> String {
    // Only known, non-secret codes are displayed. Never echo an arbitrary node
    // body: a faulty node could include a phrase/password in a parser error.
    let json: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
    let reason = json
        .get("reason")
        .or_else(|| json.get("error"))
        .and_then(|v| v.as_str())
        .unwrap_or(text.trim());
    let code = match reason {
        "ceremony_in_progress"
        | "ceremony_client_mismatch"
        | "ceremony_expired"
        | "ceremony_lost"
        | "password_unavailable"
        | "backup_check_failed"
        | "bad_device_proof"
        | "identity_generation_failed" => reason,
        _ => "node_refused",
    };
    format!("Local owner setup refused (HTTP {}, {code}). No completion is confirmed. Check the node or cancel this attempt before starting again.", status.as_u16())
}
async fn request(
    state: &NodeState,
    method: reqwest::Method,
    path: &str,
    body: Option<&str>,
) -> Result<Zeroizing<Vec<u8>>, String> {
    guard(state)?;
    state.require_network_authority(&method, path)?;
    ensure_fresh_token(state).await;
    let token = state
        .checked_token(&method, path)?
        .ok_or("Pair this app before owner setup.")?;
    let mut request = state
        .http
        .request(method, format!("{}{path}", state.api_base))
        .bearer_auth(token)
        .timeout(Duration::from_secs(30));
    if let Some(body) = body {
        request = request
            .header("Content-Type", "application/json")
            .body(body.to_owned());
    }
    // Never automatically retry a mutating request, including on authentication failure.
    let mut response = request.send().await.map_err(|_| {
        "The node response was lost. Setup outcome is unknown; check the node before retrying."
            .to_string()
    })?;
    let status = response.status();
    let mut bytes = Zeroizing::new(Vec::new());
    while let Some(chunk) = response.chunk().await.map_err(|_| {
        "The node response was lost. Setup outcome is unknown; check the node before retrying."
    })? {
        if bytes.len() + chunk.len() > 8192 {
            return Err(
                "The node returned an invalid setup response. Check the node before retrying."
                    .into(),
            );
        }
        bytes.extend_from_slice(&chunk);
    }
    if !status.is_success() {
        return Err(refusal(status, std::str::from_utf8(&bytes).unwrap_or("")));
    }
    Ok(bytes)
}
async fn bootstrap(state: &NodeState) -> Result<Bootstrap, String> {
    let bytes = request(state, reqwest::Method::GET, "/bootstrap/state", None).await?;
    serde_json::from_slice(&bytes)
        .map_err(|_| "The node returned an invalid bootstrap state.".into())
}
fn metadata(reply: &Pending) -> Result<Metadata, String> {
    let hex = |s: &str, len| s.len() == len && s.bytes().all(|b| b.is_ascii_hexdigit());
    let words = reply.mnemonic.split_whitespace().count();
    if !hex(&reply.ceremony_id, 32)
        || !hex(&reply.node_id, 64)
        || ![12, 24].contains(&words)
        || reply.backup_check.iter().any(|i| *i >= words)
        || reply.backup_check[0] == reply.backup_check[1]
        || reply.backup_check[0] == reply.backup_check[2]
        || reply.backup_check[1] == reply.backup_check[2]
    {
        return Err(
            "The node returned an invalid ceremony. Cancel this attempt and start again.".into(),
        );
    }
    Ok(Metadata {
        ceremony_id: reply.ceremony_id.clone(),
        node_id: reply.node_id.clone(),
        submitted: false,
    })
}
pub async fn create(state: &NodeState) -> Result<Pending, String> {
    guard(state)?;
    // Checked before any recovery phrase exists: finalize would otherwise
    // refuse only after the words were shown and checked.
    let enroll = !state.owner.no_touch_id.load(Ordering::SeqCst);
    if enroll && !touch_id_available(state) {
        return Err(TOUCH_ID_GONE.into());
    }
    let _operation = state.owner.operation.lock().await;
    let state_reply = bootstrap(state).await?;
    if state_reply.state != "bootstrap"
        || !state_reply.local_owner.available
        || state_reply.local_owner.enroll_device != enroll
    {
        return Err("This node is not accepting local owner setup. Nothing was created.".into());
    }
    if state_reply.local_owner.pending {
        request(
            state,
            reqwest::Method::DELETE,
            "/identity/pending/current",
            None,
        )
        .await?;
    }
    *state.owner.pending.lock().unwrap() = None;
    let bytes = request(
        state,
        reqwest::Method::POST,
        "/identity/create-pending",
        None,
    )
    .await?;
    let reply: Pending = serde_json::from_slice(&bytes).map_err(|_| {
        "The create response was unreadable. Start again to discard its pending phrase."
    })?;
    *state.owner.pending.lock().unwrap() = Some(metadata(&reply)?);
    Ok(reply)
}
pub async fn cancel(state: &NodeState, ceremony_id: Option<&str>) -> Result<(), String> {
    guard(state)?;
    let _operation = state.owner.operation.lock().await;
    let id = ceremony_id.unwrap_or("current");
    if id != "current" && (id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit())) {
        return Err("Invalid ceremony id; cancellation was not sent.".into());
    }
    request(
        state,
        reqwest::Method::DELETE,
        &format!("/identity/pending/{id}"),
        None,
    )
    .await?;
    let mut pending = state.owner.pending.lock().unwrap();
    if id == "current" || pending.as_ref().is_some_and(|p| p.ceremony_id == id) {
        *pending = None;
    }
    Ok(())
}
/// In-app restore while the owner setup is on. The node is in its first-run
/// state and keeps the restored identity under this Mac's Keychain password,
/// as it does for a new one. A restore enrolls no device, so this Mac then
/// says plainly that it cannot approve spending.
pub async fn restore(
    app: &AppHandle<impl tauri::Runtime>,
    state: &NodeState,
    phrase: &str,
) -> Result<String, String> {
    guard(state)?;
    let _operation = state.owner.operation.lock().await;
    let node_id = send_restore(state, phrase).await?;
    restart_and_verify_with(app, state, &node_id, Approvals::Restored).await?;
    Ok(node_id)
}
/// The node half of `restore`: the phrase goes to the node once and is never
/// kept, logged or echoed. Refusals never repeat a node body.
pub async fn restore_request(state: &NodeState, phrase: &str) -> Result<String, String> {
    guard(state)?;
    let _operation = state.owner.operation.lock().await;
    send_restore(state, phrase).await
}
async fn send_restore(state: &NodeState, phrase: &str) -> Result<String, String> {
    let reply = bootstrap(state).await?;
    if reply.state != "bootstrap" || !reply.can_restore {
        return Err(RESTORE_CLOSED.into());
    }
    if reply.local_owner.pending {
        // A phrase from an abandoned "create" would block the restore.
        request(state, reqwest::Method::DELETE, "/identity/pending/current", None).await?;
    }
    *state.owner.pending.lock().unwrap() = None;
    let body = Zeroizing::new(serde_json::json!({ "mnemonic": phrase }).to_string());
    let bytes = match request(state, reqwest::Method::POST, "/identity/restore", Some(&body)).await {
        Ok(bytes) => bytes,
        Err(error) if error.starts_with("Local owner setup refused (HTTP 400,") => {
            return Err(RESTORE_REFUSED.into())
        }
        Err(error) => return Err(error),
    };
    drop(body);
    #[derive(Deserialize)]
    struct Reply {
        node_id: String,
        restart_required: bool,
    }
    let reply: Reply = serde_json::from_slice(&bytes)
        .map_err(|_| "The node returned an invalid restore response. Check the node before retrying.")?;
    if reply.node_id.len() != 64
        || !reply.node_id.bytes().all(|b| b.is_ascii_hexdigit())
        || !reply.restart_required
    {
        return Err("The node returned an invalid restore response. Check the node before retrying.".into());
    }
    Ok(reply.node_id)
}
fn fingerprint(node_id: &str) -> String {
    let hash = blake3::keyed_hash(
        blake3::hash(b"bitsov-identity-fingerprint-v1").as_bytes(),
        node_id.as_bytes(),
    );
    hex::encode(&hash.as_bytes()[..16])
}
fn key_id(public: &str) -> Result<String, String> {
    let bytes = hex::decode(public).map_err(|_| "Invalid device public key")?;
    if bytes.len() != 65 || bytes[0] != 4 {
        return Err("Invalid device public key".into());
    }
    Ok(hex::encode(&blake3::hash(&bytes).as_bytes()[..16]))
}

/// What the Touch ID sheet asks for here. macOS writes the rest of that sentence in the
/// language this Mac speaks, so the reason follows it. Fixed strings, chosen by the host
/// alone: nothing from the renderer reaches the sheet. The words are not part of what is
/// signed (`registration_message`).
const BACKUP_REASON_EN: &str = "set up this Mac as the owner device for your new BitSov identity";
const BACKUP_REASON_DA: &str = "gøre denne Mac til ejerenhed for din nye BitSov-identitet";
fn backup_reason(system_language: Option<&str>) -> &'static str {
    match system_language.and_then(|tag| tag.split(['-', '_']).next()) {
        Some(tag) if tag.eq_ignore_ascii_case("da") => BACKUP_REASON_DA,
        _ => BACKUP_REASON_EN,
    }
}
fn system_language() -> Option<String> {
    #[cfg(target_os = "macos")]
    return bitsov_ffi::system_language::first();
    #[cfg(not(target_os = "macos"))]
    None
}

/// Which of the three typed words (0-based) no recovery phrase can contain: a misspelling.
/// Read against the public word list only. Whether a real word is the right one, only the
/// node knows, and this app keeps nothing it could compare with.
fn misspelt(words: &[Zeroizing<String>; 3]) -> Vec<usize> {
    let list = bip39::Language::English;
    (0..words.len()).filter(|i| list.find_word(&words[*i]).is_none()).collect()
}
/// Read by the setup screen (`src/onboarding/backupCheck.ts`): positions, never a word.
const MISSPELT: &str = "backup_word_misspelt:";

pub async fn finalize(
    app: &AppHandle<impl tauri::Runtime>,
    state: &NodeState,
    words: [Zeroizing<String>; 3],
) -> Result<(), String> {
    guard(state)?;
    let _operation = state.owner.operation.lock().await;
    let mut pending = state
        .owner
        .pending
        .lock()
        .unwrap()
        .clone()
        .ok_or("The phrase is no longer available. Cancel and create a new identity.")?;
    if pending.submitted {
        return Err("A finalize was already sent. Check the node before retrying.".into());
    }
    // Before Touch ID and before anything is written or sent: the same press works again.
    let wrong = misspelt(&words);
    if !wrong.is_empty() {
        let at: Vec<String> = wrong.iter().map(usize::to_string).collect();
        return Err(format!("{MISSPELT}{}", at.join(",")));
    }
    let client_id = match &*state.auth.lock().unwrap() {
        AuthMode::Paired(session) if session.scopes.iter().any(|s| s == "identity") => {
            session.client_id.clone()
        }
        _ => return Err("A bootstrap pairing with identity authority is required.".into()),
    };
    let store = device_store(state).map_err(|e| e.message)?;
    if state.owner.no_touch_id.load(Ordering::SeqCst) {
        // This node was started without device enrollment: no device key, no
        // Touch ID prompt, and nothing for a biometric Keychain item to protect.
        submit(state, &store, &mut pending, None, &words).await?;
        drop(words);
        return restart_and_verify(app, state, &pending.node_id).await;
    }
    if !touch_id_available(state) {
        // Nothing is submitted yet, so the same confirm press works again once
        // the sensor can be used (lid open, lockout cleared).
        return Err("Touch ID cannot be used on this Mac right now (for example, the lid is closed, no fingerprint is added, or Touch ID is locked after failed tries). Nothing was set up. Open the lid, add a fingerprint in System Settings → Touch ID & Password, or unlock the Mac with its login password if Touch ID is locked. Then confirm again, or cancel setup.".into());
    }
    let (blob, mut record) = match local_key(state, &store).map_err(|e| e.message)? {
        Some(key) => key,
        None => {
            let policy = *state.device_policy.lock().unwrap();
            let (blob, public) = tokio::task::spawn_blocking(move || device_key::create(policy))
                .await
                .map_err(|_| "Creating the device key stopped unexpectedly.")?
                .map_err(|e| device_error(e).message)?;
            let record = device::Record {
                public_key: hex::encode(public),
                ..Default::default()
            };
            {
                let _guard = state.device_lifecycle.lock().unwrap();
                device::save_blob(&store, &blob).map_err(|e| e.message)?;
                device::save_record(&store, &record).map_err(|e| e.message)?;
            }
            (device_signing_key(&store, &record, blob).map_err(|e| e.message)?, record)
        }
    };
    let proof = device_sign(
        blob,
        device::registration_message(
            &fingerprint(&pending.node_id),
            &client_id,
            &record.public_key,
        ),
        backup_reason(system_language().as_deref()).into(),
    )
    .await
    .map_err(|e| e.message)?;
    record.key_id = Some(key_id(&record.public_key)?);
    record.registered = false;
    record.pending = None;
    {
        let _guard = state.device_lifecycle.lock().unwrap();
        device::save_record(&store, &record).map_err(|e| e.message)?;
    }
    // Bind the #237 launcher password to the committed node identity before
    // finalize. The new item is device-only and protected by current biometry.
    let config = state.config.lock().unwrap().clone().ok_or("The sidecar config is unavailable.")?;
    let dir = config.parent().ok_or("The sidecar directory is unavailable.")?.to_path_buf();
    let node = pending.node_id.clone();
    // Best effort: a Mac without Touch ID (or an unsigned build) must still be
    // able to finish the owner ceremony. It just can't remote-unlock a home node
    // until the item is saved; the legacy-item migration retries later.
    let saved = tokio::task::spawn_blocking(move || {
        let password = owner_password::load(&dir, false)?;
        home_keychain::save_password(&node, &password)
    }).await;
    if !matches!(saved, Ok(Ok(()))) {
        eprintln!("[local-owner] biometric unlock password not saved; remote unlock stays unavailable on this Mac");
    }
    submit(state, &store, &mut pending, Some((&record, &proof)), &words).await?;
    drop(words);
    restart_and_verify(app, state, &pending.node_id).await
}

async fn submit(
    state: &NodeState,
    store: &Path,
    pending: &mut Metadata,
    device: Option<(&device::Record, &str)>,
    words: &[Zeroizing<String>; 3],
) -> Result<(), String> {
    // All durable data here is public. This receipt survives a lost reply/app exit.
    pending.submitted = true;
    device::write_private(
        &store.join("local-owner-attempt.json"),
        serde_json::to_string(&*pending).unwrap().as_bytes(),
    )
    .map_err(|e| e.to_string())?;
    std::fs::File::open(store)
        .and_then(|dir| dir.sync_all())
        .map_err(|_| "Could not durably save this Mac's setup record; finalize was not sent.")?;
    *state.owner.pending.lock().unwrap() = Some(pending.clone());
    #[derive(Serialize)]
    struct Device<'a> {
        public_key: &'a str,
        name: &'a str,
        proof: &'a str,
    }
    #[derive(Serialize)]
    struct Body<'a> {
        ceremony_id: &'a str,
        backup_words: &'a [Zeroizing<String>; 3],
        #[serde(skip_serializing_if = "Option::is_none")]
        device: Option<Device<'a>>,
    }
    let body = Zeroizing::new(
        serde_json::to_string(&Body {
            ceremony_id: &pending.ceremony_id,
            backup_words: words,
            device: device.map(|(record, proof)| Device {
                public_key: &record.public_key,
                name: "BitSov app on this Mac",
                proof,
            }),
        })
        .map_err(|_| "Could not encode backup confirmation")?,
    );
    let response = request(
        state,
        reqwest::Method::POST,
        "/identity/finalize",
        Some(&body),
    )
    .await;
    drop(body);
    // The one refusal that proves nothing was set up and that the node still holds this very
    // phrase: the words can be typed again (it drops the phrase itself after the third try).
    // Every other failure keeps the attempt as sent, to be checked and never repeated.
    if response.as_ref().is_err_and(|e| e.starts_with("Local owner setup refused (HTTP 400, backup_check_failed)")) {
        pending.submitted = false;
        *state.owner.pending.lock().unwrap() = Some(pending.clone());
    }
    let response = response?;
    #[derive(Deserialize)]
    struct Reply {
        node_id: String,
        restart_required: bool,
        device_key_id: Option<String>,
    }
    let reply: Reply = serde_json::from_slice(&response)
        .map_err(|_| "Finalize returned an invalid response. Check the node before retrying.")?;
    if reply.node_id != pending.node_id
        || !reply.restart_required
        || reply.device_key_id != device.and_then(|(record, _)| record.key_id.clone())
    {
        return Err(
            "Finalize returned a different identity or device. Check the node before retrying."
                .into(),
        );
    }
    Ok(())
}

/// The receipt `submit` writes before finalize is sent. Only a missing file
/// is `None`; a damaged one is refused rather than read as "no setup known".
fn load_attempt(store: &Path) -> Result<Option<Metadata>, String> {
    const DAMAGED: &str = "The saved owner setup record is damaged. Check the node before starting again.";
    device::read_private(&store.join("local-owner-attempt.json"))
        .map_err(|_| DAMAGED.to_string())?
        .map(|bytes| serde_json::from_slice(&bytes).map_err(|_| DAMAGED.to_string()))
        .transpose()
}

pub async fn reconcile(
    app: &AppHandle<impl tauri::Runtime>,
    state: &NodeState,
) -> Result<(), String> {
    guard(state)?;
    let _operation = state.owner.operation.lock().await;
    if bootstrap(state).await.is_ok_and(|b| b.state == "bootstrap") {
        return Err("The node has not committed this identity. Cancel this attempt and create a new phrase.".into());
    }
    let store = device_store(state).map_err(|e| e.message)?;
    let cached = state.owner.pending.lock().unwrap().clone();
    let pending = match cached {
        Some(pending) => pending,
        None => load_attempt(&store)?
            .ok_or("No submitted owner setup is known. Reopen the app to check the node.")?,
    };
    if !pending.submitted {
        return Err("No backup confirmation was submitted. Cancel this attempt.".into());
    }
    restart_and_verify(app, state, &pending.node_id).await
}
async fn restart_and_verify(
    app: &AppHandle<impl tauri::Runtime>,
    state: &NodeState,
    expected: &str,
) -> Result<(), String> {
    let approvals = if state.owner.no_touch_id.load(Ordering::SeqCst) {
        Approvals::NoTouchId
    } else {
        Approvals::TouchId
    };
    restart_and_verify_with(app, state, expected, approvals).await
}
pub(crate) async fn restart_and_verify_with(
    app: &AppHandle<impl tauri::Runtime>,
    state: &NodeState,
    expected: &str,
    approvals: Approvals,
) -> Result<(), String> {
    // Own only our child; do not use restore's legacy listener-adoption/kill path.
    *state.ready.lock().unwrap() = false;
    *state.token.lock().unwrap() = None;
    #[cfg(test)]
    let substitute_dependencies = state.owner.test_completion_dependencies.load(Ordering::SeqCst);
    #[cfg(not(test))]
    let substitute_dependencies = false;
    if !substitute_dependencies {
        let config = state
            .config
            .lock()
            .unwrap()
            .clone()
            .ok_or("The sidecar config is unavailable.")?;
        state.stop_for_restart(NODE_SHUTDOWN_BUDGET);
        spawn_node(app, &config)?;
        wait_for_health(state).await?;
    }
    reauthenticate(state).await?;
    if bootstrap(state).await.is_ok_and(|b| b.state == "bootstrap") {
        return Err("The node did not commit an identity. Cancel and start a new ceremony.".into());
    }
    if fetch_node_id(state).await? != expected {
        return Err(
            "The running identity does not match the ceremony. Owner setup is not confirmed."
                .into(),
        );
    }
    if approvals != Approvals::TouchId {
        // No device was enrolled: say so in plain words and go live.
        let note = if approvals == Approvals::Restored && touch_id_available(state) {
            RESTORED_NOTE
        } else {
            NO_TOUCH_ID_NOTE
        };
        mark_live(state, expected).await?;
        *state.owner.warning.lock().unwrap() = Some(note.into());
        return Ok(());
    }
    let device = if substitute_dependencies { Ok(()) } else { verify_device(state).await };
    if let Err(error) = device {
        *state.owner.warning.lock().unwrap() = Some(error.clone());
        return Err(error);
    }
    // Like finish_auth: a Mac without Touch ID (or an unsigned build) can't save
    // the biometric unlock item. The ceremony is already committed, so warn and
    // go live; only remote unlock of a home node stays unavailable.
    let warning = if substitute_dependencies { None } else { home_unlock::migrate_local_password(state, expected).await.err() };
    *state.owner.warning.lock().unwrap() = warning;
    mark_live(state, expected).await
}
async fn mark_live(state: &NodeState, expected: &str) -> Result<(), String> {
    let check = if state.signet_only {
        let generation = *state.remote_connect_generation.borrow();
        let epoch = *state.network_auth_epoch.lock().unwrap();
        let token = state.token.lock().unwrap().clone().ok_or("the node is not authenticated yet")?;
        Some((generation, epoch, require_signet_candidate_report(state, &token).await))
    } else { None };
    let current = check.as_ref().map(|_| state.remote_connect_generation.borrow());
    let mut authority = check.as_ref().map(|_| state.network_auth_epoch.lock().unwrap());
    if let Some((generation, epoch, report)) = check {
        if current.as_ref().is_some_and(|current| **current != generation)
            || authority.as_ref().is_some_and(|authority| **authority != epoch)
        {
            return Err("The connection changed during owner setup.".into());
        }
        accept_signet_candidate_report(state, authority.as_mut().unwrap(), report)?;
    }
    let mut view = state.pairing_view.lock().unwrap();
    view.bootstrap = None;
    if let AuthMode::Paired(session) = &*state.auth.lock().unwrap() {
        view.scopes = session.scopes.clone();
    }
    *state.node_id.lock().unwrap() = Some(expected.into());
    *state.ready.lock().unwrap() = true;
    *state.error.lock().unwrap() = None;
    *state.owner.pending.lock().unwrap() = None;
    Ok(())
}
pub async fn verify_device(state: &NodeState) -> Result<(), String> {
    let store = device_store(state).map_err(|e| e.message)?;
    let (_, mut record) = local_key(state, &store).map_err(|e| e.message)?.ok_or("This Mac is not added as an owner device yet. Ask the person who set up your box to add it; setup cannot reopen on a box that is already set up.")?;
    let binding = device_binding(state).await.map_err(|e| e.message)?;
    let id = key_id(&record.public_key)?;
    if binding.device_approvals.as_deref() != Some("enabled")
        || !binding.device_keys.iter().any(|k| k.key_id == id)
    {
        return Err("This Mac needs approval before it can approve payments. It has only what your box allows it. Ask the person who set up your box to add it; the recovery phrase cannot be shown again.".into());
    }
    let _guard = state.device_lifecycle.lock().unwrap();
    if device::load_record(&store).as_ref() != Some(&record) {
        return Err(
            "This Mac's device key changed while checking enrollment. Check the node again.".into(),
        );
    }
    record.key_id = Some(id);
    record.registered = true;
    record.pending = None;
    device::save_record(&store, &record).map_err(|e| e.message)?;
    Ok(())
}

/// Checked before the owner setup starts: a Mac without Touch ID still gets the
/// setup (recovery phrase on screen, three words back, password in Keychain),
/// but its node is not asked to enroll this Mac as an approving device. Only a
/// node still waiting for its identity starts this way; an existing identity
/// starts exactly as before.
pub fn launch_without_touch_id(owner: bool, config: &Path, touch_id: bool) -> Result<bool, String> {
    Ok(owner && !touch_id && awaiting_identity(config)?)
}
/// No identity was committed yet: no config, or a config whose recovery file
/// does not exist. A committed owner identity names its encrypted file.
pub fn awaiting_identity(config: &Path) -> Result<bool, String> {
    if !config.try_exists().map_err(|_| "Cannot inspect the node config")? {
        return Ok(true);
    }
    let path = identity_file(config)?;
    if path.extension().is_some_and(|ext| ext == "enc") {
        return Ok(false);
    }
    Ok(!path.try_exists().map_err(|_| "Cannot inspect the existing identity")?)
}
pub fn start_args(config: &Path, dev: bool, owner: bool, device: bool) -> Vec<std::ffi::OsString> {
    let mut args = node_start_args(config, dev && !owner);
    if owner {
        args.extend(["--password-fd".into(), "0".into()]);
        if device {
            args.push("--local-owner-device".into());
        }
    }
    args
}
/// Retained plaintext identities need ordinary startup so the node can report
/// marker/price refusals. They are never enrolled or encrypted by a pin bump.
/// Fresh bootstrap and encrypted restarts keep the Keychain/descriptor path.
pub fn launch_enabled(enabled: bool, config: &Path) -> Result<bool, String> {
    if !enabled || !config.try_exists().map_err(|_| "Cannot inspect the node config")? {
        return Ok(enabled);
    }
    let path = identity_file(config)?;
    if path.extension().is_some_and(|ext| ext == "enc") {
        return Ok(true);
    }
    Ok(!path.try_exists().map_err(|_| "Cannot inspect the existing identity")?)
}
fn identity_file(config: &Path) -> Result<PathBuf, String> {
    let text = std::fs::read_to_string(config).map_err(|_| "Cannot read the node config")?;
    let value: toml::Value = toml::from_str(&text).map_err(|_| "Cannot parse the node config")?;
    let mnemonic = value.get("identity").and_then(|v| v.get("mnemonic_file"))
        .and_then(|v| v.as_str()).ok_or("Node config has no identity mnemonic path")?;
    let path = Path::new(mnemonic);
    // Retained configs may name a seed relative to their own directory. Checking
    // the app's cwd would mistake an existing plaintext identity for a fresh one.
    Ok(if path.is_relative() {
        config.parent().ok_or("node config directory is unknown")?.join(path)
    } else {
        path.to_path_buf()
    })
}

/// Test helper. Production launch always names the network via
/// `prepare_launch_for_network` so a later node-default change cannot drift it.
#[cfg(test)]
pub fn prepare_launch(
    config: &Path,
    load: impl FnOnce(&Path, bool) -> Result<Zeroizing<Vec<u8>>, String>,
) -> Result<Zeroizing<Vec<u8>>, String> {
    prepare_launch_for_network(config, "signet", load)
}

pub fn prepare_launch_for_network(
    config: &Path,
    network: &str,
    load: impl FnOnce(&Path, bool) -> Result<Zeroizing<Vec<u8>>, String>,
) -> Result<Zeroizing<Vec<u8>>, String> {
    prepare_launch_with(config, network, spend_keys_for_this_build(), load)
}

pub(super) fn prepare_launch_with(
    config: &Path,
    network: &str,
    spend_keys: bool,
    load: impl FnOnce(&Path, bool) -> Result<Zeroizing<Vec<u8>>, String>,
) -> Result<Zeroizing<Vec<u8>>, String> {
    let dir = config.parent().ok_or("node data directory is unknown")?;
    let fresh = may_create_password(dir)?;
    // Save/read Keychain first: writing config makes this an existing installation.
    let password = load(dir, fresh)?;
    if !config
        .try_exists()
        .map_err(|_| "Cannot inspect the node config")?
    {
        if !fresh {
            return Err("The existing node directory has no config. Restore its config before starting; owner setup will not replace existing node state.".into());
        }
        let write = if network == "signet" { write_bootstrap_config(config) }
            else { write_bootstrap_config_for_network(config, network) };
        write.map_err(|_| {
            "Could not durably write the bootstrap config; the node was not started."
        })?;
    } else {
        if add_spend_section_if_absent(config, network, spend_keys) == SpendSection::Failed {
            // The file is as it was: the box starts on its built-in limits, which
            // are lower, and reports them; the cards show what it reports.
            eprintln!("[local-owner] the beta spend limits were not added to the box config; the box keeps its built-in limits");
        }
        if add_free_replies_if_absent(config, network, free_replies_for_this_build()) == SpendSection::Failed {
            // The file is as it was: answers and declines stay paid, as before.
            eprintln!("[local-owner] free call replies were not added to the box config; replies stay paid");
        }
    }
    Ok(password)
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum SpendSection {
    /// The beta section was appended.
    Added,
    /// The file has a `[spend]` section (the beta's or a person's): never changed.
    Present,
    /// Not a signet box of a build whose box takes the keys: nothing to do.
    NotThisBox,
    /// The file could not be read or written; it is as it was.
    Failed,
}

/// A box set up before the beta limits has a settings file without `[spend]`,
/// and its file is never rewritten at setup. At each start, before the box
/// runs: append the beta section only when the file has none, the app and the
/// file both say signet, and this build's box takes the keys
/// (`spend_keys_for_this_build`). The file is replaced atomically with its own
/// bytes followed by the section, keeping its mode; any failure leaves it as it
/// was. Never on mainnet or an unknown network, never a section that is there.
pub(super) fn add_spend_section_if_absent(config: &Path, network: &str, spend_keys: bool) -> SpendSection {
    if !spend_keys || network != "signet" {
        return SpendSection::NotThisBox;
    }
    append_spend_section(config).unwrap_or(SpendSection::Failed)
}

fn append_spend_section(config: &Path) -> Result<SpendSection, Box<dyn std::error::Error>> {
    use std::io::Write;
    const KEYS: [&str; 4] = ["max_per_payment_sats", "max_daily_sats", "max_weekly_sats", "breaker_sats_per_10_minutes"];
    let meta = std::fs::symlink_metadata(config)?;
    if !meta.file_type().is_file() {
        return Err("not a plain file".into());
    }
    let before = std::fs::read(config)?;
    let parsed: toml::Table = toml::from_str(std::str::from_utf8(&before)?)?;
    let on_signet = parsed.get("lightning").and_then(|l| l.get("network")).and_then(|n| n.as_str()) == Some("signet");
    if !on_signet {
        return Ok(SpendSection::NotThisBox);
    }
    if parsed.contains_key("spend") {
        return Ok(SpendSection::Present);
    }
    let spend = spend_section("signet").ok_or("no beta section")?;
    let mut text = before.clone();
    if !text.is_empty() && !text.ends_with(b"\n") {
        text.push(b'\n');
    }
    text.extend_from_slice(b"\n[spend]\n");
    for key in KEYS {
        let n = spend[key].as_u64().ok_or("beta section key")?;
        text.extend_from_slice(format!("{key} = {n}\n").as_bytes());
    }
    // The result must read back as the same file plus exactly the beta section.
    let after: toml::Table = toml::from_str(std::str::from_utf8(&text)?)?;
    let added = after.get("spend").and_then(|s| s.as_table()).ok_or("section did not read back")?;
    if added.len() != KEYS.len() || KEYS.iter().any(|k| added.get(*k).and_then(|v| v.as_integer()) != spend[*k].as_i64()) {
        return Err("section did not read back".into());
    }
    let dir = config.parent().ok_or("missing config directory")?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(&text)?;
    tmp.as_file().set_permissions(meta.permissions())?;
    tmp.as_file().sync_all()?;
    tmp.persist(config)?;
    // The file is replaced; a folder sync that fails does not undo that.
    let _ = std::fs::File::open(dir).and_then(|d| d.sync_all());
    Ok(SpendSection::Added)
}

/// `[calls] call_reply_free_v1`: the box answers and declines a ringing call
/// for free when the caller's box takes it too; nothing else changes.
const FREE_REPLIES_KEY: &str = "call_reply_free_v1";

/// A signet box set up before free call replies: at each start, before the box
/// runs, add `call_reply_free_v1 = true` to its `[calls]` (or a `[calls]` with
/// only that key when it has none), only when the app and the file both say
/// signet, this build has the beta flag and its box takes the key
/// (`free_replies_for_this_build`), and the file does not name the key at all:
/// a person's own `false` stays. The line goes right under the one `[calls]`
/// header; the result must read back as exactly the file before plus this one
/// key, or nothing is written. Replaced atomically with its mode kept, as for
/// `[spend]`; any failure leaves the file as it was. Returns the same outcomes.
pub(super) fn add_free_replies_if_absent(config: &Path, network: &str, takes: bool) -> SpendSection {
    if !takes || network != "signet" {
        return SpendSection::NotThisBox;
    }
    insert_free_replies(config).unwrap_or(SpendSection::Failed)
}

fn insert_free_replies(config: &Path) -> Result<SpendSection, Box<dyn std::error::Error>> {
    use std::io::Write;
    let meta = std::fs::symlink_metadata(config)?;
    if !meta.file_type().is_file() {
        return Err("not a plain file".into());
    }
    let before = std::fs::read(config)?;
    let text = std::str::from_utf8(&before)?;
    let parsed: toml::Table = toml::from_str(text)?;
    let on_signet = parsed.get("lightning").and_then(|l| l.get("network")).and_then(|n| n.as_str()) == Some("signet");
    if !on_signet {
        return Ok(SpendSection::NotThisBox);
    }
    let line = format!("{FREE_REPLIES_KEY} = true\n");
    let out = match parsed.get("calls") {
        None => {
            let mut out = text.to_string();
            if !out.is_empty() && !out.ends_with('\n') {
                out.push('\n');
            }
            out.push_str("\n[calls]\n");
            out.push_str(&line);
            out
        }
        Some(toml::Value::Table(calls)) if calls.contains_key(FREE_REPLIES_KEY) => return Ok(SpendSection::Present),
        Some(toml::Value::Table(_)) => {
            // Exactly one `[calls]` header line (a comment after it allowed).
            let lines: Vec<&str> = text.split_inclusive('\n').collect();
            let at: Vec<usize> =
                lines.iter().enumerate().filter(|(_, l)| l.split('#').next().unwrap_or("").trim() == "[calls]").map(|(i, _)| i).collect();
            let [at] = at[..] else { return Err("not one [calls] header".into()) };
            let mut out = String::with_capacity(text.len() + line.len() + 1);
            for (i, l) in lines.iter().enumerate() {
                out.push_str(l);
                if i == at {
                    if !l.ends_with('\n') {
                        out.push('\n');
                    }
                    out.push_str(&line);
                }
            }
            out
        }
        // `calls = 1`: not a table, not a shape this app writes into.
        Some(_) => return Ok(SpendSection::NotThisBox),
    };
    // The same document with exactly this one key added, or nothing is written.
    let after: toml::Table = toml::from_str(&out)?;
    let mut expected = parsed.clone();
    expected
        .entry("calls")
        .or_insert(toml::Value::Table(toml::Table::new()))
        .as_table_mut()
        .ok_or("calls is not a table")?
        .insert(FREE_REPLIES_KEY.into(), toml::Value::Boolean(true));
    if after != expected {
        return Err("the file did not read back as before plus the key".into());
    }
    let dir = config.parent().ok_or("missing config directory")?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(out.as_bytes())?;
    tmp.as_file().set_permissions(meta.permissions())?;
    tmp.as_file().sync_all()?;
    tmp.persist(config)?;
    let _ = std::fs::File::open(dir).and_then(|d| d.sync_all());
    Ok(SpendSection::Added)
}

/// #237 has no config-only CLI. Match prepare_start's default_for_tier(Full),
/// relying on node serde defaults except where the constructor differs. No seed,
/// marker, database or identity directory is created. Keep in sync with the node
/// when promoting the gated sidecar pin (see docs/LOCAL_OWNER_CEREMONY.md).
/// Product first-run mirrors rc25 `init --tier full --network signet`
/// (signet Esplora endpoints), with a 10-minute call limit for the app budget.
/// Bitcoin remains an explicit `--network bitcoin` fixture only.
fn write_bootstrap_config(config: &Path) -> Result<(), Box<dyn std::error::Error>> {
    write_bootstrap_config_for_network(config, "signet")
}

/// The starter hub this build gives a new box: mesh node id, mesh address,
/// Lightning key, Lightning address. build.rs checked them and stops a build whose
/// starter balance is on without one; empty values mean this build has no hub.
pub(crate) struct BuildStarterHub {
    pub node_id: &'static str,
    pub addr: &'static str,
    pub ln_pubkey: &'static str,
    pub ln_addr: &'static str,
}

pub(crate) fn build_starter_hub() -> Option<BuildStarterHub> {
    let hub = BuildStarterHub {
        node_id: option_env!("BITSOV_STARTER_HUB_NODE_ID").unwrap_or(""),
        addr: option_env!("BITSOV_STARTER_HUB_ADDR").unwrap_or(""),
        ln_pubkey: option_env!("BITSOV_STARTER_HUB_LN_PUBKEY").unwrap_or(""),
        ln_addr: option_env!("BITSOV_STARTER_HUB_LN_ADDR").unwrap_or(""),
    };
    let named = [hub.node_id, hub.addr, hub.ln_pubkey, hub.ln_addr].iter().all(|v| !v.is_empty());
    (named && option_env!("VITE_STARTER_BALANCE") == Some("1")).then_some(hub)
}

/// The box version this build bundles (scripts/fetch-node-sidecar.sh `TAG`).
pub(crate) const PINNED_NODE_TAG: &str = match option_env!("BITSOV_PINNED_NODE_TAG") {
    Some(tag) => tag,
    None => "",
};

/// The beta spend bounds a new box of this build is given (`[spend]`, box
/// v0.3.0-rc28 and later): 6,000 sats a payment plus a 10-sat routing
/// allowance, 12,500 sats in any 24 hours, 25,000 in any 7 days, two such
/// payments per 10 minutes. The box loads it: 6,010 ≤ 12,500 ≤ 25,000, each
/// within its hard maximum, and a breaker (12,100) at least the per-payment. Only with VITE_BETA_SPEND_LIMITS, and only when the bundled box
/// takes the keys: an older box refuses any unknown key and would not start.
/// Never on a mainnet box (`spend_section`).
pub(crate) fn spend_keys_for_this_build() -> bool {
    crate::budget::beta_spend_limits() && crate::box_version::box_takes_spend_keys(PINNED_NODE_TAG)
}

/// Free call replies (`[calls] call_reply_free_v1 = true`) for a signet box
/// of this build: only with VITE_BETA_SPEND_LIMITS, and only when the bundled
/// box takes the key (v0.3.0-rc25 and later); an older box refuses it and
/// would not start. Never on mainnet (`write_bootstrap_config_flags`).
pub(crate) fn free_replies_for_this_build() -> bool {
    crate::budget::beta_spend_limits() && crate::box_version::box_takes_free_replies(PINNED_NODE_TAG)
}

/// The call length a new signet box of a beta build gets: 20 minutes, about
/// 321 sats with its closing reserve at the template price, inside every beta
/// bound (6,010 a payment, 12,500 a day, 12,100 in 10 minutes). Without the
/// beta flag the template's 10 stays (set in #386 to fit the app's budget of
/// then). Every box version takes the key. An existing box keeps the value in
/// its file: the app never rewrites a value that is there.
pub(crate) const BETA_CALL_MINUTES: u16 = 20;

pub(crate) fn call_minutes_for_this_build() -> Option<u16> {
    crate::budget::beta_spend_limits().then_some(BETA_CALL_MINUTES)
}

/// Only on signet; None on mainnet. Raised bounds on a box with real money need the
/// owner's own `allow_on_mainnet`, a deliberate act at the box: this app
/// never writes that switch, and never raised keys a mainnet box would refuse
/// without it. A mainnet box keeps the node's defaults.
pub(super) fn spend_section(network: &str) -> Option<serde_json::Value> {
    (network == "signet").then(|| serde_json::json!({
        "max_per_payment_sats": 6_010, "max_daily_sats": 12_500,
        "max_weekly_sats": 25_000, "breaker_sats_per_10_minutes": 12_100
    }))
}

pub(super) fn write_bootstrap_config_for_network(config: &Path, network: &str) -> Result<(), Box<dyn std::error::Error>> {
    write_bootstrap_config_with_hub(config, network, build_starter_hub().as_ref())
}

/// The box's first config. On signet the box opens its door with a price, and a
/// build's starter hub is its only listed peer to start with and its Lightning
/// liquidity provider, so the box can ask it for a starter channel; mainnet gets
/// neither.
pub(super) fn write_bootstrap_config_with_hub(
    config: &Path,
    network: &str,
    hub: Option<&BuildStarterHub>,
) -> Result<(), Box<dyn std::error::Error>> {
    write_bootstrap_config_full(config, network, hub, spend_keys_for_this_build())
}

pub(super) fn write_bootstrap_config_full(
    config: &Path,
    network: &str,
    hub: Option<&BuildStarterHub>,
    spend_keys: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let beta = BootstrapBeta { free_replies: free_replies_for_this_build(), call_minutes: call_minutes_for_this_build() };
    write_bootstrap_config_flags(config, network, hub, spend_keys, beta)
}

/// What a beta build writes into a new signet box beyond the product template.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct BootstrapBeta {
    /// `[calls] call_reply_free_v1 = true` (`free_replies_for_this_build`).
    pub free_replies: bool,
    /// `[calls] max_call_minutes`, when not the template's 10.
    pub call_minutes: Option<u16>,
}

pub(super) fn write_bootstrap_config_flags(
    config: &Path,
    network: &str,
    hub: Option<&BuildStarterHub>,
    spend_keys: bool,
    beta: BootstrapBeta,
) -> Result<(), Box<dyn std::error::Error>> {
    use std::io::Write;
    let (esplora, fallback, chain, chain_fallback) = match network {
        "bitcoin" => ("https://blockstream.info/api", "https://mempool.space/api", "https://blockstream.info", "https://mempool.space"),
        "signet" => ("https://mempool.space/signet/api", "https://blockstream.info/signet/api", "https://mempool.space/signet", "https://blockstream.info/signet"),
        _ => return Err("An explicit supported network is required for local setup.".into()),
    };
    let dir = std::fs::canonicalize(config.parent().ok_or("missing config directory")?)?;
    let value = serde_json::json!({
        "tier": "full",
        "setup_page": {"port": 8080},
        "identity": {"mnemonic_file": dir.join("identity/mnemonic.txt")},
        "network": {"listen_addr": "0.0.0.0:9736", "tier": "T2"},
        "lightning": {
            "backend": "ldk", "network": network,
            "max_channel_capacity_sats": 1_000_000,
            "max_total_channel_capacity_sats": 2_000_000,
            "esplora_url": esplora,
            "esplora_url_fallback": fallback,
            "listening_address": "0.0.0.0:9735"
        },
        "chain": {
            "backend": "esplora", "api_url": chain,
            "esplora_url_fallback": chain_fallback
        },
        "payment_gate": {"verify_lightning_settlement": true},
        "storage": {"backend": "sqlite", "path": dir.join("konsensus.db")},
        "backup": {"scb_dir": dir.join("backups")},
        "api": {"audit_log_path": dir.join("audit.jsonl"), "operator_probes_enabled": false},
        // rc25 init defaults; cap call duration to the app budget.
        "pricing": {"call_block_msat": 10_000},
        "calls": {"max_call_minutes": 10},
        "pairing": {"second_device_claim_v1": true, "second_device_enrollment": false},
        "starter": {"enabled": false, "allow_mainnet": false, "hub_node_id": ""},
        "starter_hub": {
            "enabled": false, "allow_mainnet": false,
            "capacity_sats": 100_000, "push_sats": 10_000,
            "lifetime_budget_sats": 2_000_000, "max_opens_per_day": 20,
            "max_concurrent_opens": 4, "max_funding_fee_sats": 2_000,
            "funding_priority": "economy"
        }
    });
    let mut value = value;
    // A signet box opens its door with a price: a node the box has not listed may
    // connect, and gets nothing until it has paid the box's own first-contact
    // price. The node starts in this mode only with settlement checking on (set
    // above). Mainnet leaves the key out and keeps the node's default, listed
    // contacts only.
    if network == "signet" {
        value["admission_mode"] = "price_open".into();
    }
    if let (Some(hub), "signet") = (hub, network) {
        value["starter"] = serde_json::json!({"enabled": true, "allow_mainnet": false, "hub_node_id": hub.node_id});
        value["peers"] = serde_json::json!([{
            "node_id": hub.node_id, "addr": hub.addr, "label": "Starter hub", "auto_connect": true
        }]);
        // `trust_no_reserve`: the box keeps no anchor reserve for channels from
        // this hub. The starter channel is usable before it confirms because the
        // hub opens it as an LSPS2 channel, not because of this setting.
        value["lightning"]["liquidity"] = serde_json::json!({
            "enabled": true,
            "selected_provider": hub.ln_pubkey,
            "providers": [{"node_id": hub.ln_pubkey, "address": hub.ln_addr, "trust_no_reserve": true}]
        });
    }
    if let Some(spend) = spend_section(network).filter(|_| spend_keys) {
        value["spend"] = spend;
    }
    // Free answers and declines between boxes that both take them, and the
    // beta call length; signet only.
    if network == "signet" {
        if beta.free_replies {
            value["calls"][FREE_REPLIES_KEY] = serde_json::Value::Bool(true);
        }
        if let Some(minutes) = beta.call_minutes {
            value["calls"]["max_call_minutes"] = minutes.into();
        }
    }
    let text = toml::to_string_pretty(&value)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
    tmp.write_all(text.as_bytes())?;
    tmp.as_file().sync_all()?;
    tmp.persist_noclobber(config)?;
    std::fs::File::open(&dir)?.sync_all()?;
    Ok(())
}

pub fn may_create_password(dir: &Path) -> Result<bool, String> {
    // Only an empty node directory is eligible for a NEW password. The app's
    // pairing directory is not node state. The node still makes the authoritative
    // emptiness decision; the app never adopts/removes interrupted staging.
    let entries = std::fs::read_dir(dir)
        .map_err(|_| "Cannot inspect the node directory before Keychain setup.")?;
    for entry in entries {
        let entry =
            entry.map_err(|_| "Cannot inspect the node directory before Keychain setup.")?;
        if entry.file_name() != PAIRING_STORE_DIR {
            return Ok(false);
        }
    }
    Ok(true)
}

#[cfg(test)]
mod spend_upgrade_tests {
    use super::*;

    const BETA: &str = "\n[spend]\nmax_per_payment_sats = 6010\nmax_daily_sats = 12500\nmax_weekly_sats = 25000\nbreaker_sats_per_10_minutes = 12100\n";

    /// A box set up before this update: its file has no [spend].
    fn box_file(network: &str) -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("konsensus.toml");
        write_bootstrap_config_full(&config, network, None, false).unwrap();
        (dir, config)
    }
    fn bytes(p: &Path) -> Vec<u8> {
        std::fs::read(p).unwrap()
    }
    fn load(_: &Path, _: bool) -> Result<Zeroizing<Vec<u8>>, String> {
        Ok(Zeroizing::new(b"pw".to_vec()))
    }

    #[test]
    fn a_signet_box_without_the_section_gets_it_and_nothing_else_changes() {
        let (dir, config) = box_file("signet");
        #[cfg(unix)]
        std::fs::set_permissions(&config, std::os::unix::fs::PermissionsExt::from_mode(0o640)).unwrap();
        let before = bytes(&config);
        assert_eq!(add_spend_section_if_absent(&config, "signet", true), SpendSection::Added);
        let after = bytes(&config);
        assert!(after.starts_with(&before), "the rest of the file byte for byte");
        assert_eq!(&after[before.len()..], BETA.as_bytes());
        let read: toml::Value = toml::from_str(std::str::from_utf8(&after).unwrap()).unwrap();
        assert_eq!(read["spend"]["max_per_payment_sats"].as_integer(), Some(6_010));
        assert_eq!(read["spend"].as_table().unwrap().len(), 4);
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&config).unwrap().permissions()) & 0o777, 0o640);
        // No temp file left behind.
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_file_without_a_last_newline_gets_one_before_the_section() {
        let (_dir, config) = box_file("signet");
        let mut text = bytes(&config);
        while text.last() == Some(&b'\n') {
            text.pop();
        }
        std::fs::write(&config, &text).unwrap();
        assert_eq!(add_spend_section_if_absent(&config, "signet", true), SpendSection::Added);
        let after = bytes(&config);
        assert!(after.starts_with(&text));
        assert_eq!(&after[text.len()..], format!("\n{BETA}").as_bytes());
    }

    #[test]
    fn a_section_that_is_there_is_never_changed_beta_or_edited() {
        for section in [BETA, "\n[spend]\nmax_per_payment_sats = 1000\n", "\n[spend]\nmax_weekly_sats = 90000 # mine\n", "\n[spend]\n"] {
            let (_dir, config) = box_file("signet");
            let mut text = bytes(&config);
            text.extend_from_slice(section.as_bytes());
            std::fs::write(&config, &text).unwrap();
            assert_eq!(add_spend_section_if_absent(&config, "signet", true), SpendSection::Present, "{section}");
            assert_eq!(bytes(&config), text, "{section}");
        }
    }

    #[test]
    fn never_on_mainnet_an_unknown_network_or_without_the_keys() {
        let (_dir, config) = box_file("bitcoin");
        let before = bytes(&config);
        // A mainnet file is never changed, whatever network the app was told.
        for network in ["bitcoin", "signet"] {
            assert_eq!(add_spend_section_if_absent(&config, network, true), SpendSection::NotThisBox, "{network}");
            assert_eq!(bytes(&config), before);
        }
        let (_dir, config) = box_file("signet");
        let before = bytes(&config);
        for network in ["bitcoin", "regtest", "testnet", ""] {
            assert_eq!(add_spend_section_if_absent(&config, network, true), SpendSection::NotThisBox, "{network}");
        }
        // This build, or the box it bundles, does not take the keys.
        assert_eq!(add_spend_section_if_absent(&config, "signet", false), SpendSection::NotThisBox);
        assert_eq!(bytes(&config), before);
        // A file that names no network, another one, or not as text.
        for text in ["tier = \"full\"\n", "[lightning]\nnetwork = \"regtest\"\n", "[lightning]\nnetwork = 7\n", "lightning = 1\n"] {
            std::fs::write(&config, text).unwrap();
            assert_eq!(add_spend_section_if_absent(&config, "signet", true), SpendSection::NotThisBox, "{text}");
            assert_eq!(std::fs::read_to_string(&config).unwrap(), text);
        }
    }

    #[test]
    fn an_unreadable_file_is_left_as_it_is() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("konsensus.toml");
        assert_eq!(add_spend_section_if_absent(&config, "signet", true), SpendSection::Failed, "missing");
        let broken = "[lightning\nnetwork = \"signet\"\n";
        std::fs::write(&config, broken).unwrap();
        assert_eq!(add_spend_section_if_absent(&config, "signet", true), SpendSection::Failed, "not TOML");
        assert_eq!(std::fs::read_to_string(&config).unwrap(), broken);
        std::fs::write(&config, [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(add_spend_section_if_absent(&config, "signet", true), SpendSection::Failed, "not text");
        assert_eq!(bytes(&config), vec![0xff, 0xfe, 0x00]);
        // A link is never replaced by a file, and what it points to stays.
        #[cfg(unix)]
        {
            let (_other, real) = box_file("signet");
            let link = dir.path().join("linked.toml");
            std::os::unix::fs::symlink(&real, &link).unwrap();
            let before = bytes(&real);
            assert_eq!(add_spend_section_if_absent(&link, "signet", true), SpendSection::Failed);
            assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
            assert_eq!(bytes(&real), before);
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_failed_write_leaves_the_file_and_the_box_starts_as_before() {
        use std::os::unix::fs::PermissionsExt;
        let (dir, config) = box_file("signet");
        let before = bytes(&config);
        // The folder takes no new file, so the temp file cannot be made.
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
        let got = add_spend_section_if_absent(&config, "signet", true);
        let started = prepare_launch_with(&config, "signet", true, load);
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(got, SpendSection::Failed);
        assert_eq!(bytes(&config), before);
        assert_eq!(started.unwrap().as_slice(), b"pw", "the start goes on");
    }

    #[test]
    fn two_starts_add_it_once() {
        let (_dir, config) = box_file("signet");
        prepare_launch_with(&config, "signet", true, load).unwrap();
        let once = bytes(&config);
        assert!(std::str::from_utf8(&once).unwrap().ends_with(BETA));
        prepare_launch_with(&config, "signet", true, load).unwrap();
        assert_eq!(bytes(&config), once);
        // Without the keys in this build, a start leaves the file as it is.
        let (_dir, config) = box_file("signet");
        let before = bytes(&config);
        prepare_launch_with(&config, "signet", false, load).unwrap();
        assert_eq!(bytes(&config), before);
        // A mainnet start never adds it.
        let (_dir, config) = box_file("bitcoin");
        let before = bytes(&config);
        prepare_launch_with(&config, "bitcoin", true, load).unwrap();
        assert_eq!(bytes(&config), before);
    }
}

#[cfg(test)]
mod free_replies_tests {
    use super::*;

    /// A box set up before this update: its file has `[calls]` without the key.
    fn box_file(network: &str) -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("konsensus.toml");
        write_bootstrap_config_flags(&config, network, None, false, BootstrapBeta::default()).unwrap();
        (dir, config)
    }
    fn read(p: &Path) -> toml::Table {
        toml::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
    }

    #[test]
    fn a_new_signet_box_of_a_beta_build_gets_free_replies_and_mainnet_never() {
        let dir = tempfile::tempdir().unwrap();
        for (network, free, on) in [("signet", true, true), ("signet", false, false), ("bitcoin", true, false)] {
            let config = dir.path().join(format!("{network}-{free}.toml"));
            write_bootstrap_config_flags(&config, network, None, false, BootstrapBeta { free_replies: free, call_minutes: None }).unwrap();
            let calls = read(&config)["calls"].as_table().unwrap().clone();
            assert_eq!(calls.get(FREE_REPLIES_KEY).and_then(|v| v.as_bool()), on.then_some(true), "{network} {free}");
            // The template's call length stays.
            assert_eq!(calls["max_call_minutes"].as_integer(), Some(10));
        }
    }

    #[test]
    fn a_new_signet_box_of_a_beta_build_calls_for_20_minutes_inside_every_beta_bound() {
        let dir = tempfile::tempdir().unwrap();
        let beta = BootstrapBeta { free_replies: false, call_minutes: Some(BETA_CALL_MINUTES) };
        for (network, minutes) in [("signet", 20), ("bitcoin", 10)] {
            let config = dir.path().join(format!("{network}.toml"));
            write_bootstrap_config_flags(&config, network, None, false, beta).unwrap();
            assert_eq!(read(&config)["calls"]["max_call_minutes"].as_integer(), Some(minutes), "{network}");
        }
        // The whole hold at the template price (10 sats a minute plus at most
        // 5 routing) and its closing reserve fits one payment, a day and the brake.
        let hold_msat = u64::from(BETA_CALL_MINUTES) * (10_000 + 5_000) + 21_000;
        let b = crate::grant::SpendBounds::BETA;
        assert!(hold_msat <= b.per_payment_max_msat && hold_msat <= b.daily_max_msat && hold_msat <= b.max_msat_per_10_minutes, "{hold_msat}");
        // A build without the beta flag keeps the template's 10.
        assert_eq!(call_minutes_for_this_build(), crate::budget::beta_spend_limits().then_some(20));
    }

    #[test]
    fn an_existing_signet_box_gets_the_one_key_under_its_calls_and_nothing_else_changes() {
        let (dir, config) = box_file("signet");
        #[cfg(unix)]
        std::fs::set_permissions(&config, std::os::unix::fs::PermissionsExt::from_mode(0o640)).unwrap();
        let before = std::fs::read_to_string(&config).unwrap();
        let mut expected = read(&config);
        assert_eq!(add_free_replies_if_absent(&config, "signet", true), SpendSection::Added);
        let after = std::fs::read_to_string(&config).unwrap();
        // Only one line more, right under [calls]; every other line as it was.
        assert_eq!(after.lines().count(), before.lines().count() + 1);
        let at = after.lines().position(|l| l == "[calls]").unwrap();
        assert_eq!(after.lines().nth(at + 1), Some("call_reply_free_v1 = true"));
        assert_eq!(after.replacen("call_reply_free_v1 = true\n", "", 1), before);
        expected["calls"].as_table_mut().unwrap().insert(FREE_REPLIES_KEY.into(), toml::Value::Boolean(true));
        assert_eq!(read(&config), expected);
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&config).unwrap().permissions()) & 0o777, 0o640);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1, "no temp file left");
        // A second start: there already, never changed.
        assert_eq!(add_free_replies_if_absent(&config, "signet", true), SpendSection::Present);
        assert_eq!(std::fs::read_to_string(&config).unwrap(), after);
    }

    #[test]
    fn the_key_a_person_wrote_stays_whatever_it_says() {
        for line in ["call_reply_free_v1 = false", "call_reply_free_v1 = true", "call_reply_free_v1 = \"yes\""] {
            let (_dir, config) = box_file("signet");
            let text = std::fs::read_to_string(&config).unwrap().replacen("[calls]\n", &format!("[calls]\n{line}\n"), 1);
            std::fs::write(&config, &text).unwrap();
            assert_eq!(add_free_replies_if_absent(&config, "signet", true), SpendSection::Present, "{line}");
            assert_eq!(std::fs::read_to_string(&config).unwrap(), text);
        }
    }

    #[test]
    fn a_file_without_calls_gets_a_calls_with_only_the_key() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("konsensus.toml");
        let text = "tier = \"full\"\n[lightning]\nnetwork = \"signet\"";
        std::fs::write(&config, text).unwrap();
        assert_eq!(add_free_replies_if_absent(&config, "signet", true), SpendSection::Added);
        assert_eq!(std::fs::read_to_string(&config).unwrap(), format!("{text}\n\n[calls]\ncall_reply_free_v1 = true\n"));
    }

    #[test]
    fn a_shape_it_cannot_add_to_safely_is_left_as_it_is() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("konsensus.toml");
        for (text, want) in [
            // An inline table: no `[calls]` header to write under, so nothing is written.
            ("calls = { max_call_minutes = 10 }\n[lightning]\nnetwork = \"signet\"\n", SpendSection::Failed),
            // A header inside a string as well as the real one: two candidates, nothing written.
            ("note = \"\"\"\n[calls]\n\"\"\"\n[lightning]\nnetwork = \"signet\"\n[calls]\nmax_call_minutes = 10\n", SpendSection::Failed),
            ("[lightning\nnetwork = \"signet\"\n", SpendSection::Failed),
        ] {
            std::fs::write(&config, text).unwrap();
            assert_eq!(add_free_replies_if_absent(&config, "signet", true), want, "{text}");
            assert_eq!(std::fs::read_to_string(&config).unwrap(), text);
        }
    }

    #[test]
    fn never_on_mainnet_an_unknown_network_or_a_build_whose_box_refuses_the_key() {
        let (_dir, config) = box_file("bitcoin");
        let before = std::fs::read(&config).unwrap();
        for network in ["bitcoin", "signet"] {
            assert_eq!(add_free_replies_if_absent(&config, network, true), SpendSection::NotThisBox, "{network}");
        }
        assert_eq!(std::fs::read(&config).unwrap(), before);
        let (_dir, config) = box_file("signet");
        let before = std::fs::read(&config).unwrap();
        for network in ["regtest", "testnet", ""] {
            assert_eq!(add_free_replies_if_absent(&config, network, true), SpendSection::NotThisBox, "{network}");
        }
        assert_eq!(add_free_replies_if_absent(&config, "signet", false), SpendSection::NotThisBox);
        assert_eq!(std::fs::read(&config).unwrap(), before);
        // This build adds it only with the beta flag and a bundled box that takes it.
        assert_eq!(
            free_replies_for_this_build(),
            crate::budget::beta_spend_limits() && crate::box_version::box_takes_free_replies(PINNED_NODE_TAG)
        );
    }

    #[test]
    fn the_box_takes_the_key_from_rc25() {
        use crate::box_version::box_takes_free_replies;
        for (tag, takes) in [("v0.3.0-rc24", false), ("v0.3.0-rc25", true), ("v0.3.0-rc28", true), ("v0.3.0", true), ("v0.4.0-rc1", true), ("v0.2.9", false), ("", false)] {
            assert_eq!(box_takes_free_replies(tag), takes, "{tag}");
        }
    }
}

#[cfg(test)]
mod lifecycle_tests {
    use super::*;
    #[test]
    fn retained_plaintext_skips_owner_password_but_fresh_and_encrypted_keep_it() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("konsensus.toml");
        assert!(launch_enabled(true, &config).unwrap());
        assert!(!launch_enabled(false, &config).unwrap());
        let seed = dir.path().join("mnemonic.txt");
        std::fs::write(&seed, "retained-identity").unwrap();
        let original = format!("[identity]\nmnemonic_file = {:?}\n", seed);
        std::fs::write(&config, &original).unwrap();
        assert!(!launch_enabled(true, &config).unwrap());
        std::fs::write(dir.path().join("NODE_INITIALIZED"), "marker").unwrap();
        assert!(!launch_enabled(true, &config).unwrap());
        assert_eq!(std::fs::read_to_string(&config).unwrap(), original);
        assert_eq!(std::fs::read_to_string(&seed).unwrap(), "retained-identity");
        // An encrypted installation must never fall back to passwordless startup,
        // even if its encrypted seed or Keychain password is missing.
        std::fs::write(&config, format!("[identity]\nmnemonic_file = {:?}\n", dir.path().join("identity/mnemonic.enc"))).unwrap();
        assert!(launch_enabled(true, &config).unwrap());
        std::fs::write(&config, "invalid config").unwrap();
        assert!(launch_enabled(true, &config).is_err());
        assert!(!launch_enabled(false, &config).unwrap());
    }
    #[test]
    fn only_a_node_still_waiting_for_its_identity_starts_without_touch_id() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("konsensus.toml");
        // Fresh Mac, no Touch ID: checked before the node starts, so the owner
        // setup runs without asking the node to enroll this Mac.
        assert!(launch_without_touch_id(true, &config, false).unwrap());
        assert!(!launch_without_touch_id(true, &config, true).unwrap());
        assert!(!launch_without_touch_id(false, &config, false).unwrap());
        // Bootstrap config written, identity not created yet (setup interrupted).
        let words_file = dir.path().join("identity").join(["mnemonic", "txt"].join("."));
        std::fs::write(&config, format!("[identity]\nmnemonic_file = {:?}\n", words_file)).unwrap();
        assert!(launch_without_touch_id(true, &config, false).unwrap());
        // Once an identity exists the node starts as before.
        std::fs::create_dir_all(words_file.parent().unwrap()).unwrap();
        let enc = dir.path().join("identity").join(["mnemonic", "enc"].join("."));
        std::fs::write(&enc, b"encrypted").unwrap();
        std::fs::write(&config, format!("[identity]\nmnemonic_file = {:?}\n", enc)).unwrap();
        assert!(!launch_without_touch_id(true, &config, false).unwrap());
        // The device flag is the only difference in the node's arguments.
        let path = Path::new("/tmp/node/konsensus.toml");
        assert_eq!(
            start_args(path, false, true, false),
            ["start", "--config", "/tmp/node/konsensus.toml", "--password-fd", "0"]
                .map(std::ffi::OsString::from)
        );
    }
    #[test]
    fn fresh_owner_launch_persists_only_config_after_password() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("quoted \" node");
        std::fs::create_dir(&dir).unwrap();
        let dir = std::fs::canonicalize(dir).unwrap();
        let config = dir.join("konsensus.toml");
        prepare_launch(&config, |_, fresh| {
            assert!(fresh);
            assert!(!config.exists(), "password must be durable before config");
            Ok(Zeroizing::new(b"test-password".to_vec()))
        })
        .unwrap();
        let text = std::fs::read_to_string(&config).expect("bootstrap config must exist");
        let value: toml::Value = toml::from_str(&text).unwrap();
        assert_eq!(value["tier"].as_str(), Some("full"));
        assert_eq!(
            value["identity"]["mnemonic_file"].as_str(),
            dir.join("identity/mnemonic.txt").to_str()
        );
        assert_eq!(value["lightning"]["backend"].as_str(), Some("ldk"));
        assert_eq!(value["lightning"]["network"].as_str(), Some("signet"));
        assert_eq!(value["network"]["tier"].as_str(), Some("T2"));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        prepare_launch(&config, |_, fresh| {
            assert!(!fresh);
            Ok(Zeroizing::new(b"test-password".to_vec()))
        })
        .unwrap();
        assert_eq!(std::fs::read_to_string(&config).unwrap(), text);
    }
    #[test]
    fn password_failure_and_nonempty_directory_never_get_bootstrap_config() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("konsensus.toml");
        assert!(prepare_launch(&config, |_, _| Err("Keychain unavailable".into())).is_err());
        assert!(!config.exists());
        std::fs::create_dir(dir.path().join("identity")).unwrap();
        assert!(prepare_launch(&config, |_, fresh| {
            assert!(!fresh);
            Ok(Zeroizing::new(vec![1]))
        })
        .is_err());
        assert!(!config.exists());
    }
    #[tokio::test]
    async fn legacy_device_mutations_cannot_replace_the_first_run_key() {
        let state = NodeState::for_api("http://127.0.0.1:1/api/v1");
        state.owner.active.store(true, Ordering::SeqCst);
        state.pairing_view.lock().unwrap().bootstrap = Some("bootstrap".into());
        assert_eq!(
            do_device_key_register(&state).await.unwrap_err().code,
            "local_owner_ceremony"
        );
        assert_eq!(
            do_device_key_cancel(&state).await.unwrap_err().code,
            "local_owner_ceremony"
        );
        state.remote_mode.store(true, Ordering::SeqCst);
        assert!(allow_legacy_device_change(&state).is_ok());
    }
    #[tokio::test]
    async fn verified_live_identity_replaces_stale_bootstrap_view_and_scopes() {
        let state = NodeState::for_api("http://127.0.0.1:1/api/v1");
        state.pairing_view.lock().unwrap().bootstrap = Some("bootstrap".into());
        state.pairing_view.lock().unwrap().scopes = vec!["identity".into()];
        *state.auth.lock().unwrap() = AuthMode::Paired(PairedSession {
            client_id: "client".into(),
            scopes: vec!["read".into(), "receive".into()],
            token: "test".into(),
            expires_at: i64::MAX,
        });
        mark_live(&state, "expected").await.unwrap();
        assert!(state.pairing_view.lock().unwrap().bootstrap.is_none());
        assert_eq!(
            state.pairing_view.lock().unwrap().scopes,
            ["read", "receive"]
        );
        assert!(state.status_snapshot().ready);
        assert_eq!(state.status_snapshot().node_id.as_deref(), Some("expected"));
    }
    #[test]
    fn password_creation_needs_positive_empty_directory_and_args_never_have_a_secret() {
        let dir = tempfile::tempdir().unwrap();
        assert!(may_create_password(dir.path()).unwrap());
        std::fs::create_dir(dir.path().join(PAIRING_STORE_DIR)).unwrap();
        assert!(may_create_password(dir.path()).unwrap());
        for name in [
            "konsensus.toml",
            "identity",
            "NODE_INITIALIZED",
            ".init-interrupted",
            "wallet.db",
        ] {
            let path = dir.path().join(name);
            std::fs::write(&path, b"existing").unwrap();
            assert!(!may_create_password(dir.path()).unwrap());
            std::fs::remove_file(path).unwrap();
        }
        let config = Path::new("/tmp/node/konsensus.toml");
        assert_eq!(
            start_args(config, false, false, true),
            node_start_args(config, false)
        );
        assert_eq!(
            start_args(config, true, false, true),
            node_start_args(config, true)
        );
        let args = start_args(config, true, true, true);
        assert_eq!(
            args,
            [
                "start",
                "--config",
                "/tmp/node/konsensus.toml",
                "--password-fd",
                "0",
                "--local-owner-device"
            ]
            .map(std::ffi::OsString::from)
        );
    }
    #[tokio::test]
    async fn finalize_success_and_refusals_keep_only_a_public_durable_receipt() {
        for (status, response, expected_error) in [
            (200, serde_json::json!({"node_id":"b".repeat(64),"restart_required":true,"device_key_id":"key"}).to_string(), None),
            (400, "backup_check_failed".into(), Some("backup_check_failed")),
            (403, "bad_device_proof".into(), Some("bad_device_proof")),
            (410, "ceremony_lost".into(), Some("ceremony_lost")),
            (410, "ceremony_expired".into(), Some("ceremony_expired")),
            (409, "ceremony_in_progress".into(), Some("ceremony_in_progress")),
            (200, "truncated".into(), Some("invalid response")),
        ] {
            let (state, server) = tests::mock(vec![("POST /api/v1/identity/finalize", status, response)]);
            let dir = tempfile::tempdir().unwrap();
            let mut pending = Metadata { ceremony_id:"a".repeat(32), node_id:"b".repeat(64), submitted:false };
            let record = device::Record { public_key:"04".into(), key_id:Some("key".into()), ..Default::default() };
            let words = ["abandon", "above", "abuse"].map(|s| Zeroizing::new(s.to_string()));
            let result = submit(&state, dir.path(), &mut pending, Some((&record, "mock-der-proof")), &words).await;
            if let Some(error) = expected_error { assert!(result.unwrap_err().contains(error)); } else { result.unwrap(); }
            let receipt = std::fs::read_to_string(dir.path().join("local-owner-attempt.json")).unwrap();
            for secret in ["abandon", "above", "abuse", "mnemonic", "password", "mock-der-proof"] { assert!(!receipt.contains(secret)); }
            // Only words that did not match leave the attempt open for another try.
            assert_eq!(state.owner.pending.lock().unwrap().as_ref().unwrap().submitted, expected_error != Some("backup_check_failed"));
            server.join().unwrap();
        }
    }
    #[tokio::test]
    async fn words_that_did_not_match_can_be_typed_again_for_the_same_phrase() {
        let (state, server, bodies) = tests::mock_recording(vec![
            ("POST /api/v1/identity/finalize", 400, r#"{"reason":"backup_check_failed"}"#.into()),
            ("POST /api/v1/identity/finalize", 200, serde_json::json!({"node_id":"b".repeat(64),"restart_required":true,"device_key_id":null}).to_string()),
        ]);
        let dir = tempfile::tempdir().unwrap();
        let mut pending = Metadata { ceremony_id: "a".repeat(32), node_id: "b".repeat(64), submitted: false };
        let words = ["abandon", "above", "abuse"].map(|s| Zeroizing::new(s.to_string()));
        assert!(submit(&state, dir.path(), &mut pending, None, &words).await.unwrap_err().contains("backup_check_failed"));
        // The next press starts from what the state kept, as `finalize` does.
        let mut again = state.owner.pending.lock().unwrap().clone().unwrap();
        assert!(!again.submitted);
        submit(&state, dir.path(), &mut again, None, &words).await.unwrap();
        server.join().unwrap();
        let sent: Vec<serde_json::Value> = bodies.lock().unwrap().iter().map(|b| serde_json::from_str(b).unwrap()).collect();
        assert_eq!(sent[0]["ceremony_id"], sent[1]["ceremony_id"]);
        assert!(state.owner.pending.lock().unwrap().as_ref().unwrap().submitted);
    }
    #[test]
    fn a_misspelt_word_is_named_by_its_place_and_a_real_one_is_not_judged() {
        let typed = |w: [&str; 3]| w.map(|s| Zeroizing::new(s.to_string()));
        assert_eq!(misspelt(&typed(["abandon", "above", "abuse"])), Vec::<usize>::new());
        // A real word in the wrong place: only the node can tell.
        assert_eq!(misspelt(&typed(["zoo", "above", "abuse"])), Vec::<usize>::new());
        assert_eq!(misspelt(&typed(["abandon", "abowe", "abuse"])), vec![1]);
        assert_eq!(misspelt(&typed(["", "above above", "abu"])), vec![0, 1, 2]);
    }
    #[test]
    fn the_touch_id_reason_is_one_of_two_fixed_lines_by_the_macs_own_language() {
        for da in ["da", "da-DK", "DA_dk"] {
            assert_eq!(backup_reason(Some(da)), "gøre denne Mac til ejerenhed for din nye BitSov-identitet");
        }
        for other in [None, Some(""), Some("en-DK"), Some("de-DE"), Some("dan"), Some("sv, da")] {
            assert_eq!(backup_reason(other), "set up this Mac as the owner device for your new BitSov identity");
        }
    }
    #[tokio::test]
    async fn lost_finalize_cannot_be_silently_replayed() {
        let state = NodeState::for_api("http://127.0.0.1:1/api/v1");
        state.owner.active.store(true, Ordering::SeqCst);
        *state.token.lock().unwrap() = Some("test".into());
        let dir = tempfile::tempdir().unwrap();
        let mut pending = Metadata {
            ceremony_id: "a".repeat(32),
            node_id: "b".repeat(64),
            submitted: false,
        };
        let record = device::Record::default();
        let words = ["abandon", "above", "abuse"].map(|s| Zeroizing::new(s.to_string()));
        let error = submit(
            &state,
            dir.path(),
            &mut pending,
            Some((&record, "mock-der-proof")),
            &words,
        )
        .await
        .unwrap_err();
        assert!(error.contains("outcome is unknown"));
        assert!(
            state
                .owner
                .pending
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .submitted
        );
        assert!(dir.path().join("local-owner-attempt.json").exists());
    }
    /// After a restart this receipt is the only proof finalize was sent: any
    /// damaged file is refused, never read as "no setup known".
    #[cfg(unix)]
    #[test]
    fn submitted_attempt_receipt_fails_closed() {
        use crate::store_matrix::{assert_refuses, json_cases, write_private, Store};
        let pending = Metadata { ceremony_id: "a".repeat(32), node_id: "b".repeat(64), submitted: true };
        let valid = serde_json::to_vec(&pending).unwrap();
        let dir = tempfile::tempdir().unwrap();
        write_private(&dir.path().join("local-owner-attempt.json"), &valid);
        assert!(load_attempt(dir.path()).unwrap().unwrap().submitted);
        let store = Store {
            name: "local-owner-attempt.json",
            valid,
            version_key: None,
            prepare: &|_| {},
            file: &|dir| dir.join("local-owner-attempt.json"),
            load: &|dir| load_attempt(dir).map(drop),
            may_create: &[],
        };
        assert_ne!(assert_refuses(&store, &json_cases(&store)), 0);
    }
}

/// Legacy registration must not replace the key being bound by first-run setup.
pub fn allow_legacy_device_change(state: &NodeState) -> Result<(), ActionError> {
    if state.owner.active.load(Ordering::SeqCst)
        && !state.remote_mode.load(Ordering::SeqCst)
        && state.pairing_view.lock().unwrap().bootstrap.is_some()
    {
        return Err(ActionError::new(
            "local_owner_ceremony",
            "Use the local owner setup to manage this Mac's first device key.",
        ));
    }
    Ok(())
}

// Uses the Unix-only beta network fixtures.
#[cfg(all(test, unix))]
#[path = "local_owner/network_tests.rs"]
mod network_tests;
