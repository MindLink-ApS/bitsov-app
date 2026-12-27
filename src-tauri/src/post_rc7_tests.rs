use super::*;
use std::io::{BufRead, Read, Write};

// Registered only by tests that need the real supervisor to finish draining
// output and recording exit. Notify retains a permit if the child exits before
// the test starts awaiting it; no wall-clock deadline races suite load.
#[cfg(unix)]
#[derive(Default)]
pub(super) struct SupervisorExit(pub tokio::sync::Notify);

// Scripted node responses on a private loopback port; never a user's node.
fn responses(
    replies: Vec<(&'static str, u16, serde_json::Value)>,
) -> (NodeState, std::thread::JoinHandle<()>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://127.0.0.1:{}/api/v1", listener.local_addr().unwrap().port());
    let thread = std::thread::spawn(move || {
        for (expected, status, body) in replies {
            let (stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = std::io::BufReader::new(stream);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert!(line.starts_with(expected), "unexpected request: {line}");
            let mut length = 0;
            let mut auth = false;
            loop {
                line.clear();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if let Some(v) = line.to_lowercase().strip_prefix("content-length: ") {
                    length = v.trim().parse().unwrap();
                }
                auth |= line
                    .to_lowercase()
                    .starts_with("authorization: bearer test-token");
            }
            let mut input = vec![0; length];
            reader.read_exact(&mut input).unwrap();
            if expected.starts_with("POST /api/v1/identity/restore ") {
                assert!(auth);
                let input: serde_json::Value = serde_json::from_slice(&input).unwrap();
                assert_eq!(
                    input,
                    serde_json::json!({"mnemonic": "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"})
                );
            }
            let body = body.to_string();
            write!(reader.get_mut(), "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        }
    });
    let state = NodeState::for_api(base);
    *state.token.lock().unwrap() = Some("test-token".into());
    (state, thread)
}
const PHRASE: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

#[tokio::test]
async fn restore_refuses_remote_before_any_request() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let state = NodeState::for_api(format!("http://127.0.0.1:{}/api/v1", listener.local_addr().unwrap().port()));
    state.remote_mode.store(true, Ordering::SeqCst);
    let result = tokio::time::timeout(Duration::from_millis(200), request_identity_restore(&state, PHRASE)).await;
    assert!(matches!(result, Ok(Err(ref e)) if e == "Identity restore is only available for the local supervised node."));
    assert!(matches!(listener.accept(), Err(e) if e.kind() == std::io::ErrorKind::WouldBlock), "no probe or phrase may reach the remote node");
}

#[tokio::test]
async fn restore_uses_bootstrap_router_or_rc7_live_fallback() {
    for bootstrap in [true, false] {
        let probe = if bootstrap {
            serde_json::json!({"state":"bootstrap", "can_restore":true})
        } else {
            serde_json::json!({})
        };
        let (state, server) = responses(vec![
            (
                "GET /api/v1/bootstrap/state ",
                if bootstrap { 200 } else { 404 },
                probe,
            ),
            (
                "POST /api/v1/identity/restore ",
                200,
                serde_json::json!({"node_id":"restored", "restart_required":true}),
            ),
        ]);
        let restored = request_identity_restore(&state, PHRASE).await.unwrap();
        assert_eq!(restored.node_id, "restored");
        assert!(restored.restart_required);
        server.join().unwrap();
    }
}

#[tokio::test]
async fn restore_probe_failure_never_falls_back_or_sends_phrase() {
    for status in [401, 403, 500] {
        let (state, server) = responses(vec![(
            "GET /api/v1/bootstrap/state ",
            status,
            serde_json::json!({"error":"refused"}),
        )]);
        assert!(request_identity_restore(&state, PHRASE).await.is_err());
        server.join().unwrap();
    }
    let (state, server) = responses(vec![(
        "GET /api/v1/bootstrap/state ",
        200,
        serde_json::json!({"state":"bootstrap", "can_restore":false}),
    )]);
    assert!(request_identity_restore(&state, PHRASE).await.is_err());
    server.join().unwrap();
}

#[tokio::test]
async fn bootstrap_is_startable_without_live_health_route() {
    let (state, server) = responses(vec![
        ("GET /api/v1/health ", 404, serde_json::json!({})),
        (
            "GET /api/v1/bootstrap/state ",
            200,
            serde_json::json!({"state":"bootstrap", "can_restore":true}),
        ),
    ]);
    wait_for_health(&state).await.unwrap();
    server.join().unwrap();
}

#[test]
fn only_known_marker_refusals_offer_repair() {
    for reason in [
        "identity_without_marker",
        "identity_and_state_without_marker",
    ] {
        assert!(initialization_refusal(&format!(
            "Error: node startup refused ({reason}): missing marker"
        )));
    }
    for reason in [
        "state_without_identity",
        "initialized_missing_identity",
        "initialized_store_corrupt",
        "some_identity_without_marker",
        "NODE_INITIALIZED",
        "connection refused",
    ] {
        assert!(!initialization_refusal(reason));
    }
}

#[tokio::test]
async fn repair_needs_pending_local_refusal_and_explicit_consent() {
    let state = NodeState::default();
    assert!(repair_initialized_files(&state, true).await.is_err());
    *state.initialization_repair.lock().unwrap() = InitializationRepair::Required;
    assert!(repair_initialized_files(&state, false).await.is_err());
    assert_eq!(
        *state.initialization_repair.lock().unwrap(),
        InitializationRepair::Required
    );
    state.remote_mode.store(true, Ordering::SeqCst);
    assert!(repair_initialized_files(&state, true).await.is_err());
    state.remote_mode.store(false, Ordering::SeqCst);
    *state.external_node.lock().unwrap() = Some("/external".into());
    assert!(repair_initialized_files(&state, true).await.is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn repair_runs_once_on_consent_and_failure_stays_pending() {
    use std::os::unix::fs::PermissionsExt;
    for succeed in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("mock-node");
        let args = dir.path().join("args");
        let script = dir.path().join("mock-node.sh");
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\nprintf '%s\\n' \"$@\" > '{}'\nexit {}\n",
                args.display(),
                if succeed { 0 } else { 1 }
            ),
        )
        .unwrap();
        // Another process writes the program: while this one holds it open for writing, a child
        // of a test beside this one can keep it busy, and Linux refuses to start it.
        assert!(std::process::Command::new("cp").arg(&script).arg(&program).status().unwrap().success());
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let state = NodeState::default();
        let config = dir.path().join("a dir/konsensus.toml");
        *state.config.lock().unwrap() = Some(config.clone());
        *state.dev_sidecar.lock().unwrap() = Some(program);
        *state.initialization_repair.lock().unwrap() = InitializationRepair::Required;
        state.sidecar_terminated.store(true, Ordering::SeqCst);
        assert!(repair_initialized_files(&state, false).await.is_err());
        assert!(!args.exists());
        let (first, duplicate) = tokio::join!(
            repair_initialized_files(&state, true),
            repair_initialized_files(&state, true),
        );
        assert_eq!(first.is_ok(), succeed, "{first:?}");
        assert!(duplicate.is_err(), "in-flight repair cannot run twice");
        assert_eq!(
            std::fs::read_to_string(&args).unwrap(),
            format!(
                "repair\nmark-initialized\n--config\n{}\n--confirm\n",
                config.display()
            )
        );
        assert_eq!(
            *state.initialization_repair.lock().unwrap(),
            if succeed {
                InitializationRepair::None
            } else {
                InitializationRepair::Required
            }
        );
        if succeed {
            assert!(repair_initialized_files(&state, true).await.is_err());
        }
    }
}

#[tokio::test]
async fn restored_live_identity_clears_bootstrap_view() {
    let (state, server) = responses(vec![
        ("GET /api/v1/health ", 200, serde_json::json!({})),
        (
            "POST /api/v1/auth/local ",
            200,
            serde_json::json!({"token":"test-token"}),
        ),
        (
            "GET /api/v1/identity ",
            200,
            serde_json::json!({"node_id":"restored"}),
        ),
    ]);
    *state.auth.lock().unwrap() = AuthMode::Local;
    state.pairing_view.lock().unwrap().bootstrap = Some("bootstrap".into());
    assert!(adopt_matching_identity(&state, "restored").await.unwrap());
    assert!(state.pairing_snapshot().bootstrap.is_none());
    assert!(state.status_snapshot().ready);
    server.join().unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn supervised_refusal_waits_for_consent_then_repairs_and_starts_normally() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let marker = dir.path().join("mock-marker");
    let calls = dir.path().join("calls");
    let program = dir.path().join("mock-node");
    std::fs::write(&program, format!(r#"#!/bin/sh
printf '%s\n' "$1" >> '{}'
if [ "$1" = repair ]; then touch '{}'; exit 0; fi
if [ -f '{}' ]; then exec sleep 30; fi
printf '%s\n' 'Error: refusing to start: missing marker (identity_and_state_without_marker). Repair: konsensus repair mark-initialized --confirm' >&2
exit 1
"#, calls.display(), marker.display(), marker.display())).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    let (state, server) = responses(vec![
        ("GET /api/v1/health ", 200, serde_json::json!({})),
        ("POST /api/v1/pair/request ", 404, serde_json::json!({})),
        (
            "POST /api/v1/auth/local ",
            200,
            serde_json::json!({"token":"test-token"}),
        ),
        (
            "GET /api/v1/identity ",
            200,
            serde_json::json!({"node_id":"existing"}),
        ),
    ]);
    let config = dir.path().join("konsensus.toml");
    *state.config.lock().unwrap() = Some(config.clone());
    *state.dev_sidecar.lock().unwrap() = Some(program);
    let app = tauri::test::mock_builder()
        .manage(state)
        .manage(SupervisorExit::default())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let state = app.state::<NodeState>();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::default())
        .build()
        .unwrap();
    spawn_node(app.handle(), &config).unwrap();
    app.state::<SupervisorExit>().0.notified().await;
    assert!(state.sidecar_terminated.load(Ordering::SeqCst));
    // The waiter has seen stderr, but consent is unavailable until the
    // original startup wait returns failure (no competing authentication).
    assert_eq!(
        state.status_snapshot().initialization_repair,
        InitializationRepair::None
    );
    assert!(
        node_repair_initialized(window.clone(), app.handle().clone(), app.state(), true)
            .await
            .is_err()
    );
    assert!(wait_for_health(&state).await.is_err());
    assert_eq!(
        state.status_snapshot().initialization_repair,
        InitializationRepair::Required
    );
    assert_eq!(std::fs::read_to_string(&calls).unwrap(), "start\n");
    assert!(!marker.exists());
    assert!(
        node_repair_initialized(window.clone(), app.handle().clone(), app.state(), false)
            .await
            .is_err()
    );
    assert!(!marker.exists());
    node_repair_initialized(window, app.handle().clone(), app.state(), true)
        .await
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(&calls).unwrap(),
        "start\nrepair\nstart\n"
    );
    assert_eq!(
        state.status_snapshot().initialization_repair,
        InitializationRepair::None
    );
    assert!(state.status_snapshot().ready);
    assert_eq!(state.status_snapshot().node_id.as_deref(), Some("existing"));
    state.stop_for_restart(Duration::from_secs(2));
    server.join().unwrap();
}

#[cfg(unix)]
#[test]
fn a_delayed_exit_report_cannot_terminate_or_offer_repair_for_the_replacement() {
    let state = NodeState::default();
    let old = state
        .spawn_child(std::process::Command::new("/bin/sh").args(["-c", "exit 1"]))
        .unwrap();
    old.wait().unwrap();
    state.stop_for_restart(Duration::from_secs(1));
    let new = state
        .spawn_child(std::process::Command::new("/bin/sleep").arg("30"))
        .unwrap();
    state.record_node_exit(&old, true, true, box_restart::End::Closed);
    assert!(!state.sidecar_terminated.load(Ordering::SeqCst));
    assert!(!state.initialization_refused.load(Ordering::SeqCst));
    assert_eq!(
        state.status_snapshot().initialization_repair,
        InitializationRepair::None
    );
    new.kill().unwrap();
    new.wait().unwrap();
    state.record_node_exit(&new, false, false, box_restart::End::Closed);
    assert!(state.sidecar_terminated.load(Ordering::SeqCst));
    state.stop_for_restart(Duration::from_secs(1));
}

#[cfg(unix)]
#[tokio::test]
async fn price_floor_refusal_is_only_offered_after_failed_stderr_exit() {
    use std::os::unix::fs::PermissionsExt;
    for (diagnostic, output, exit, offered) in [
        ("pricing.web_content_msat must be at least 1000 msat (1 sat): porch read floor (BROWSE.md §3)", "&2", 1, true),
        ("pricing.web_content_msat must be at least 1000 msat (1 sat): porch read floor (BROWSE.md §3)", "&1", 1, false),
        ("pricing.web_content_msat must be at least 1000 msat (1 sat): porch read floor (BROWSE.md §3)", "&2", 0, false),
        ("pricing.web_content_msat must be at least 10000", "&2", 1, false),
        ("pricing.message_msat must be at least 1000", "&2", 1, false),
        ("rc7 ordinary startup", "&2", 0, false),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("mock-node");
        let config = dir.path().join("konsensus.toml");
        let original = include_str!("../tests/fixtures/rc7-pricing.toml");
        std::fs::write(&config, original).unwrap();
        std::fs::write(&program, format!("#!/bin/sh\nprintf '%s\\n' '{diagnostic}' >{output}\nexit {exit}\n")).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let state = NodeState::default();
        *state.config.lock().unwrap() = Some(config.clone());
        *state.dev_sidecar.lock().unwrap() = Some(program);
        let app = tauri::test::mock_builder().manage(state)
            .manage(SupervisorExit::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
        let state = app.state::<NodeState>();
        spawn_node(app.handle(), &config).unwrap();
        app.state::<SupervisorExit>().0.notified().await;
        assert!(state.sidecar_terminated.load(Ordering::SeqCst));
        assert_eq!(serde_json::to_value(state.status_snapshot().initialization_repair).unwrap(), "none");
        assert!(wait_for_health(&state).await.is_err());
        assert_eq!(serde_json::to_value(state.status_snapshot().initialization_repair).unwrap(),
            if offered { "price_floor_required" } else { "none" });
        assert_eq!(std::fs::read_to_string(&config).unwrap(), original);
        assert!(!config.with_extension("toml.bak").exists());
        state.stop_for_restart(Duration::from_secs(1));
    }
}

#[tokio::test]
async fn price_floor_repair_requires_its_own_local_stopped_consent() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("konsensus.toml");
    let original = include_str!("../tests/fixtures/rc7-pricing.toml");
    std::fs::write(&config, original).unwrap();
    let state = NodeState::default();
    *state.config.lock().unwrap() = Some(config.clone());
    for (pending, stopped, confirmed, remote, external) in [
        (InitializationRepair::None, true, true, false, false),
        (InitializationRepair::Required, true, true, false, false),
        (InitializationRepair::PriceFloorRequired, false, true, false, false),
        (InitializationRepair::PriceFloorRequired, true, false, false, false),
        (InitializationRepair::PriceFloorRequired, true, true, true, false),
        (InitializationRepair::PriceFloorRequired, true, true, false, true),
    ] {
        *state.initialization_repair.lock().unwrap() = pending;
        state.sidecar_terminated.store(stopped, Ordering::SeqCst);
        state.remote_mode.store(remote, Ordering::SeqCst);
        *state.external_node.lock().unwrap() = external.then(|| dir.path().into());
        assert!(repair_price_floor_files(&state, confirmed).is_err());
        assert_eq!(std::fs::read_to_string(&config).unwrap(), original);
        assert!(!config.with_extension("toml.bak").exists());
    }
    state.remote_mode.store(false, Ordering::SeqCst);
    *state.external_node.lock().unwrap() = None;
    assert!(repair_price_floor_files(&state, true).is_ok());
    assert_eq!(std::fs::read_to_string(&config).unwrap(), original.replacen("=  50 #", "=  1000 #", 1));
    assert_eq!(std::fs::read_to_string(config.with_extension("toml.bak")).unwrap(), original);
    assert!(repair_price_floor_files(&state, true).is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn retained_node_requires_two_separate_consents_then_authenticates_normally() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("konsensus.toml");
    let marker = dir.path().join("mock-marker");
    let calls = dir.path().join("calls");
    let program = dir.path().join("mock-node");
    let seed = dir.path().join("identity/mnemonic");
    std::fs::create_dir(seed.parent().unwrap()).unwrap();
    std::fs::write(&seed, "existing-identity").unwrap();
    let original = include_str!("../tests/fixtures/rc7-pricing.toml");
    std::fs::write(&config, original).unwrap();
    assert!(!local_owner::launch_enabled(true, &config).unwrap(),
        "a retained seed beside the config must not enable owner mode");
    std::fs::write(&program, format!(r#"#!/bin/sh
printf '%s\n' "$1" >> '{}'
if [ "$1" = repair ]; then touch '{}'; exit 0; fi
if [ ! -f '{}' ]; then
  printf '%s\n' 'Error: refusing to start (identity_without_marker)' >&2
  exit 1
fi
if grep -q '=  50 #' "$3"; then
  printf '%s\n' 'Error: pricing.web_content_msat must be at least 1000 msat (1 sat): porch read floor (BROWSE.md §3)' >&2
  exit 1
fi
exec sleep 30
"#, calls.display(), marker.display(), marker.display())).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    // Health remains unavailable until both repairs have happened. This also
    // covers the health request racing stderr/exit on the intermediate start.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let state = NodeState::for_api(format!("http://127.0.0.1:{}/api/v1", listener.local_addr().unwrap().port()));
    let server_config = config.clone();
    let server = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut authenticated = false;
        loop {
            assert!(Instant::now() < deadline, "node never finished authentication");
            let (stream, _) = match listener.accept() {
                Ok(pair) => pair,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(5)); continue;
                }
                Err(e) => panic!("{e}"),
            };
            // macOS accepted sockets inherit the listener's O_NONBLOCK.
            stream.set_nonblocking(false).unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut reader = std::io::BufReader::new(stream);
            let mut request = String::new();
            // Health probes race sidecar exit and can be cancelled after TCP
            // connect but before sending HTTP. Retire that idle fixture socket;
            // the overall deadline still requires real authentication to finish.
            match reader.read_line(&mut request) {
                Ok(0) => continue,
                Ok(_) => {},
                Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,
                Err(e) => panic!("{e}"),
            }
            let mut length = 0;
            loop {
                let mut header = String::new();
                reader.read_line(&mut header).unwrap();
                if header == "\r\n" || header.is_empty() { break; }
                if let Some(value) = header.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse::<usize>().unwrap();
                }
            }
            reader.read_exact(&mut vec![0; length]).unwrap();
            let repaired = std::fs::read_to_string(&server_config).unwrap().contains("=  1000 #");
            let (status, body, done) = if request.starts_with("GET /api/v1/health ") {
                (if repaired { 200 } else { 503 }, "{}", false)
            } else if request.starts_with("GET /api/v1/bootstrap/state ") || request.starts_with("POST /api/v1/pair/request ") {
                (404, "{}", false)
            } else if request.starts_with("POST /api/v1/auth/local ") {
                assert!(repaired, "must not authenticate before price consent");
                authenticated = true;
                (200, r#"{"token":"test-token"}"#, false)
            } else {
                assert!(request.starts_with("GET /api/v1/identity "), "{request}");
                assert!(authenticated);
                (200, r#"{"node_id":"existing"}"#, true)
            };
            write!(reader.get_mut(), "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            if done { break; }
        }
    });
    state.owner.active.store(local_owner::launch_enabled(true, &config).unwrap(), Ordering::SeqCst);
    assert!(!state.status_snapshot().local_owner, "upgrade must not request a new seed password");
    *state.config.lock().unwrap() = Some(config.clone());
    *state.dev_sidecar.lock().unwrap() = Some(program);
    let app = tauri::test::mock_builder().manage(state)
        .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
    let state = app.state::<NodeState>();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::default()).build().unwrap();
    spawn_node(app.handle(), &config).unwrap();
    assert!(wait_for_health(&state).await.is_err());
    assert_eq!(state.status_snapshot().initialization_repair, InitializationRepair::Required);
    assert!(node_repair_price_floor(window.clone(), app.handle().clone(), app.state(), true).await.is_err());
    assert!(node_repair_initialized(window.clone(), app.handle().clone(), app.state(), false).await.is_err());
    assert!(!marker.exists(), "marker repair needs its own consent");
    assert_eq!(std::fs::read_to_string(&calls).unwrap(), "start\n");
    assert_eq!(std::fs::read_to_string(&config).unwrap(), original);
    assert!(node_repair_initialized(window.clone(), app.handle().clone(), app.state(), true).await.is_err());
    assert!(marker.exists());
    assert_eq!(state.status_snapshot().initialization_repair, InitializationRepair::PriceFloorRequired);
    assert_eq!(std::fs::read_to_string(&config).unwrap(), original);
    assert!(!config.with_extension("toml.bak").exists());
    assert!(node_repair_initialized(window.clone(), app.handle().clone(), app.state(), true).await.is_err());
    assert!(node_repair_price_floor(window.clone(), app.handle().clone(), app.state(), false).await.is_err());
    assert_eq!(std::fs::read_to_string(&config).unwrap(), original);
    node_repair_price_floor(window, app.handle().clone(), app.state(), true).await.unwrap();
    assert_eq!(std::fs::read_to_string(&calls).unwrap(), "start\nrepair\nstart\nstart\n");
    assert_eq!(std::fs::read_to_string(config.with_extension("toml.bak")).unwrap(), original);
    assert!(state.status_snapshot().ready);
    assert!(!state.status_snapshot().local_owner, "retained identity cannot reopen ceremony");
    assert_eq!(std::fs::read_to_string(seed).unwrap(), "existing-identity");
    assert_eq!(state.status_snapshot().node_id.as_deref(), Some("existing"));
    assert_eq!(state.status_snapshot().initialization_repair, InitializationRepair::None);
    state.stop_for_restart(Duration::from_secs(2));
    server.join().unwrap();
}

/// A scripted stand-in for the node binary: it logs each call. `init` writes
/// placeholder files where a real init would put the config, the recovery
/// phrase and the wallet; `start` exits at once and never serves.
#[cfg(unix)]
fn scripted_first_run_node(dir: &Path) -> (PathBuf, PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    let calls = dir.join("calls");
    let program = dir.join("scripted-node");
    std::fs::write(&program, format!(r#"#!/bin/sh
printf '%s\n' "$*" >> '{}'
if [ "$1" = init ]; then
  ls -A "$3" > '{}.before-init'
  mkdir -p "$3/identity" "$3/ldk"
  printf placeholder > "$3/identity/mnemonic.txt"
  printf placeholder > "$3/ldk/wallet"
  printf '' > "$3/konsensus.toml"
  exit 0
fi
exit 1
"#, calls.display(), calls.display())).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    (program, calls)
}

#[cfg(unix)]
fn first_run_app(program: PathBuf) -> tauri::App<tauri::test::MockRuntime> {
    // Nothing listens on port 1: a health probe is refused at once.
    let state = NodeState::for_api("http://127.0.0.1:1/api/v1");
    state.local_startup.store(true, Ordering::SeqCst);
    // These tests cover the older first-run `init` path (builds without the
    // owner setup); keep them off the owner setup and the Keychain.
    state.owner.test_older_first_run.store(true, Ordering::SeqCst);
    *state.test_sidecar.lock().unwrap() = Some(program);
    tauri::test::mock_builder()
        .manage(state)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap()
}

#[cfg(unix)]
fn created_node_files(app_data: &Path) -> Vec<&'static str> {
    ["konsensus.toml", "identity", "identity/mnemonic.txt", "ldk", "ldk/wallet"]
        .into_iter()
        .filter(|name| app_data.join(name).exists())
        .collect()
}

#[cfg(unix)]
#[tokio::test]
async fn fresh_profile_startup_creates_nothing_until_the_owner_chooses_this_mac() {
    let dir = tempfile::tempdir().unwrap();
    let app_data = dir.path().join("app-data");
    let (program, calls) = scripted_first_run_node(dir.path());
    let app = first_run_app(program);
    let state = app.state::<NodeState>();

    // First launch and a relaunch: no init, no start, no seed, no wallet.
    for _ in 0..2 {
        bootstrap_node_at(app.handle(), app_data.clone()).await;
        assert!(!calls.exists(), "startup ran the node: {:?}", std::fs::read_to_string(&calls).ok());
        assert!(state.child.lock().unwrap().is_none(), "startup spawned a node");
        assert!(state.config.lock().unwrap().is_none());
        assert!(created_node_files(&app_data).is_empty(), "{:?}", created_node_files(&app_data));
        assert!(!local_setup_consent_path(&app_data).exists());
        let status = state.status_snapshot();
        assert!(status.local_setup_needed, "onboarding must be asked to show the choice");
        assert_eq!(status.error, None, "a fresh profile is not an error");
        assert!(!status.ready);
        assert!(!state.local_startup.load(Ordering::SeqCst), "a remote link can still be used");
    }

    // Without the owner's agreement nothing is recorded or created.
    let declined = node_setup_local_at(app.handle(), &state, &app_data, false).await;
    assert!(declined.unwrap_err().contains("explicit agreement"));
    assert!(!calls.exists());
    assert!(!local_setup_consent_path(&app_data).exists());
    assert!(state.status_snapshot().local_setup_needed);

    // The explicit choice: recorded first, then the usual first-run init and start.
    let chosen = node_setup_local_at(app.handle(), &state, &app_data, true).await;
    assert!(chosen.is_err(), "the stand-in node never becomes healthy");
    assert!(local_setup_consent_path(&app_data).exists());
    let log = std::fs::read_to_string(&calls).unwrap();
    let lines: Vec<&str> = log.lines().collect();
    assert_eq!(lines.len(), 2, "{log}");
    assert_eq!(
        lines[0],
        format!("init --dir {} --non-interactive --tier full --network signet", app_data.display())
    );
    assert!(lines[1].starts_with("start --config "), "{log}");
    assert_eq!(created_node_files(&app_data).len(), 5);
    // Nothing box start runs before init creates anything in the data dir (the
    // Time Machine exclusion runs only after a start, and creates nothing either):
    // init found only what the app itself keeps there.
    let before_init = std::fs::read_to_string(dir.path().join("calls.before-init")).unwrap();
    for entry in before_init.lines() {
        assert!(
            entry == PAIRING_STORE_DIR || app_data.join(entry) == local_setup_consent_path(&app_data),
            "{entry} was in the data dir before init"
        );
    }
    assert!(!state.status_snapshot().local_setup_needed);

    // The choice is used once; a second call cannot run init again.
    assert!(node_setup_local_at(app.handle(), &state, &app_data, true).await.is_err());
    assert_eq!(std::fs::read_to_string(&calls).unwrap(), log);
    state.stop_for_restart(Duration::from_secs(2));
}

/// The local owner flow creates its credential only for an empty node directory
/// (`local_owner::may_create_password`). Recording the owner's choice must not
/// make a fresh directory look used, or a fresh owner setup fails right after
/// the owner said yes.
#[test]
fn recording_the_choice_keeps_a_fresh_node_directory_fresh_for_the_local_owner() {
    let dir = tempfile::tempdir().unwrap();
    let app_data = dir.path().to_path_buf();
    assert!(local_owner::may_create_password(&app_data).unwrap());
    record_local_setup_consent(&app_data).unwrap();
    assert!(local_setup_consent_path(&app_data).exists());
    assert!(
        local_owner::may_create_password(&app_data).unwrap(),
        "the recorded choice made a fresh node directory look used"
    );
    // The recorded choice is still what lets startup proceed.
    assert!(!local_setup_needed(&app_data, &app_data.join("konsensus.toml"), false).unwrap());
    // Genuine node state still counts as used.
    std::fs::write(app_data.join("node.db"), b"").unwrap();
    assert!(!local_owner::may_create_password(&app_data).unwrap());
}

#[cfg(unix)]
#[tokio::test]
async fn existing_install_and_recorded_choice_start_without_asking() {
    // An existing config: start only, no init and no new choice recorded.
    let dir = tempfile::tempdir().unwrap();
    let app_data = dir.path().join("app-data");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join("konsensus.toml"), "").unwrap();
    let (program, calls) = scripted_first_run_node(dir.path());
    let app = first_run_app(program);
    let state = app.state::<NodeState>();
    bootstrap_node_at(app.handle(), app_data.clone()).await;
    let log = std::fs::read_to_string(&calls).unwrap();
    assert_eq!(log.lines().count(), 1, "{log}");
    assert!(log.starts_with("start --config "), "{log}");
    assert!(!state.status_snapshot().local_setup_needed);
    assert!(!local_setup_consent_path(&app_data).exists());
    state.stop_for_restart(Duration::from_secs(2));

    // A recorded choice whose first run did not finish: init resumes at startup.
    let dir = tempfile::tempdir().unwrap();
    let app_data = dir.path().join("app-data");
    record_local_setup_consent(&app_data).unwrap();
    let (program, calls) = scripted_first_run_node(dir.path());
    let app = first_run_app(program);
    let state = app.state::<NodeState>();
    bootstrap_node_at(app.handle(), app_data.clone()).await;
    let log = std::fs::read_to_string(&calls).unwrap();
    assert!(log.starts_with("init --dir "), "{log}");
    assert!(!state.status_snapshot().local_setup_needed);
    state.stop_for_restart(Duration::from_secs(2));
}

#[cfg(unix)]
#[tokio::test]
async fn local_setup_is_refused_once_a_remote_node_is_chosen() {
    let dir = tempfile::tempdir().unwrap();
    let app_data = dir.path().join("app-data");
    let (program, calls) = scripted_first_run_node(dir.path());
    let app = first_run_app(program);
    let state = app.state::<NodeState>();
    bootstrap_node_at(app.handle(), app_data.clone()).await;
    assert!(state.status_snapshot().local_setup_needed);
    state.remote_mode.store(true, Ordering::SeqCst);
    let refused = node_setup_local_at(app.handle(), &state, &app_data, true).await;
    assert!(refused.unwrap_err().contains("node at home"));
    assert!(!calls.exists());
    assert!(!local_setup_consent_path(&app_data).exists());
}

/// While this Mac's first node is being set up, a home-node link cannot be
/// saved: the next launch would prefer that link and leave the new node behind.
#[cfg(unix)]
#[tokio::test]
async fn a_home_node_link_is_refused_while_this_macs_node_is_being_set_up() {
    let dir = tempfile::tempdir().unwrap();
    let app_data = dir.path().join("app-data");
    let (program, _calls) = scripted_first_run_node(dir.path());
    let app = first_run_app(program);
    let state = app.state::<NodeState>();
    bootstrap_node_at(app.handle(), app_data.clone()).await;
    state.local_setup_running.store(true, Ordering::SeqCst);
    let link = super::remote_connect_tests::ticket("127.0.0.1:5678".into(), false);
    let refused = remote_access_import_at(app.handle(), &state, &app_data, &link).await;
    assert!(refused.unwrap_err().to_string().contains("setting up a node on this Mac"));
    assert!(remote_access::load_persisted(&app_data).unwrap().is_none(), "no home-node link was saved");
}

/// Saving a home-node link is the owner's choice of where the node runs, so
/// the offer to create one on this Mac goes away.
#[cfg(unix)]
#[tokio::test]
async fn saving_a_home_node_link_stops_offering_a_node_on_this_mac() {
    let dir = tempfile::tempdir().unwrap();
    let app_data = dir.path().join("app-data");
    let (program, calls) = scripted_first_run_node(dir.path());
    let app = first_run_app(program);
    let state = app.state::<NodeState>();
    bootstrap_node_at(app.handle(), app_data.clone()).await;
    assert!(state.status_snapshot().local_setup_needed);
    let link = super::remote_connect_tests::ticket("127.0.0.1:5678".into(), false);
    remote_access_import_at(app.handle(), &state, &app_data, &link).await.unwrap();
    assert!(!state.status_snapshot().local_setup_needed);
    assert!(!calls.exists());
    assert!(!local_setup_consent_path(&app_data).exists());
}

#[cfg(unix)]
async fn paused_initial_setup_import(resume: bool) -> Result<RemoteImportView, String> {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let app_data = dir.path().join("app-data");
    let entered = dir.path().join("init-entered");
    let release = dir.path().join("init-release");
    let program = dir.path().join("paused-node");
    std::fs::write(&program, format!(r#"#!/bin/sh
if [ "$1" = init ]; then
  : > '{}'
  while [ ! -f '{}' ]; do sleep 0.01; done
  mkdir -p "$3"
  : > "$3/konsensus.toml"
  exit 0
fi
exit 1
"#, entered.display(), release.display())).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    let app = first_run_app(program);
    let state = app.state::<NodeState>();
    if resume {
        record_local_setup_consent(&app_data).unwrap();
    } else {
        bootstrap_node_at(app.handle(), app_data.clone()).await;
    }
    let startup = async {
        if resume {
            bootstrap_node_at(app.handle(), app_data.clone()).await;
        } else {
            let _ = node_setup_local_at(app.handle(), &state, &app_data, true).await;
        }
    };
    let import = async {
        let started = tokio::time::timeout(Duration::from_secs(10), async {
            while !entered.exists() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }).await;
        if started.is_err() {
            std::fs::write(&release, b"").unwrap();
            panic!("initialization did not reach the barrier");
        }
        let link = super::remote_connect_tests::ticket("127.0.0.1:5678".into(), false);
        let result = tokio::time::timeout(Duration::from_secs(2),
            remote_access_import_at(app.handle(), &state, &app_data, &link)).await;
        std::fs::write(&release, b"").unwrap();
        result.expect("import deadlocked behind initialization")
    };
    let (_, imported) = tokio::join!(startup, import);
    assert!(app_data.join("konsensus.toml").exists(), "initialization must complete after release");
    let saved = remote_access::load_persisted(&app_data).unwrap().is_some();
    state.stop_for_restart(Duration::from_secs(2));
    assert_eq!(saved, imported.is_ok(), "import result must match persistence");
    imported.map_err(|error| error.to_string())
}

#[cfg(unix)]
#[tokio::test]
async fn explicit_initial_setup_refuses_home_link() {
    let imported = paused_initial_setup_import(false).await;
    assert!(imported.unwrap_err().contains("setting up a node on this Mac"));
}

#[cfg(unix)]
#[tokio::test]
async fn resumed_initial_setup_refuses_home_link() {
    let imported = paused_initial_setup_import(true).await;
    assert!(imported.is_err(), "a home-node link was saved while the first initialization was paused");
}

/// Desktop import is serialized with local setup on `remote_change`: while the
/// setup holds it, saving a home-node link waits instead of racing ahead.
#[cfg(unix)]
#[tokio::test]
async fn a_home_node_link_import_waits_for_the_setup_lock() {
    let dir = tempfile::tempdir().unwrap();
    let app_data = dir.path().join("app-data");
    let (program, _calls) = scripted_first_run_node(dir.path());
    let app = first_run_app(program);
    let state = app.state::<NodeState>();
    let link = super::remote_connect_tests::ticket("127.0.0.1:5678".into(), false);
    let held = state.remote_change.lock().await;
    let waited = tokio::time::timeout(
        Duration::from_millis(300),
        remote_access_import_at(app.handle(), &state, &app_data, &link),
    )
    .await;
    assert!(waited.is_err(), "import did not wait for the setup lock");
    drop(held);
    assert!(remote_access::load_persisted(&app_data).unwrap().is_none(), "nothing saved while it waited");
}

// ---- a returning owner's start ---------------------------------------------

#[cfg(unix)]
fn box_script(dir: &Path, body: &str) -> std::process::Command {
    use std::os::unix::fs::PermissionsExt;
    let program = dir.join("stand-in-box");
    std::fs::write(&program, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::process::Command::new(program)
}

#[test]
fn only_a_box_with_an_identity_or_an_accepted_link_is_a_returning_start() {
    let dir = tempfile::tempdir().unwrap();
    let app_data = dir.path();
    assert!(!has_box(app_data), "a fresh profile");
    std::fs::create_dir_all(app_data.join(PAIRING_STORE_DIR)).unwrap();
    std::fs::write(local_setup_consent_path(app_data), "{}").unwrap();
    assert!(!has_box(app_data), "the choice of this Mac alone is no box");
    // What the owner setup writes before the words are confirmed: the config, naming a file not made yet.
    let named = |file: &str| format!("[identity]\nmnemonic_file = {:?}\n", app_data.join("identity").join(file));
    std::fs::write(app_data.join("konsensus.toml"), named("mnemonic.txt")).unwrap();
    assert!(!has_box(app_data), "a setup that was begun but made no identity");
    std::fs::write(app_data.join("konsensus.toml"), named("mnemonic.enc")).unwrap();
    assert!(has_box(app_data), "a finished setup names its encrypted identity");
    std::fs::write(app_data.join("konsensus.toml"), "not a config [").unwrap();
    assert!(has_box(app_data), "a damaged config is somebody's box, never offered a new one");
    // Before startup has looked, nobody is told either way.
    let launching = NodeState::for_profile(crate::profile::AppProfile::for_identifier("com.bitsov.app"));
    assert_eq!(launching.status_snapshot().returning, None);
}

#[cfg(unix)]
#[tokio::test]
async fn a_saved_link_that_cannot_be_read_is_somebodys_and_offers_no_new_box() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let app_data = dir.path().join("app-data");
    let (program, calls) = scripted_first_run_node(dir.path());
    let link = super::remote_connect_tests::ticket("127.0.0.1:5678".into(), false);
    remote_access::import_pairing_link(&app_data, &link).unwrap();
    let app = first_run_app(program);
    note_box(&app.state::<NodeState>(), &app_data);
    let status = app.state::<NodeState>().status_snapshot();
    assert_eq!((status.returning, status.link_unreadable), (Some(false), false), "a link whose terms were never read here");
    // The one saved file: damaged, or not ours to open.
    let saved = std::fs::read_dir(&app_data).unwrap().map(|e| e.unwrap().path()).filter(|p| p.is_dir())
        .flat_map(|d| std::fs::read_dir(d).unwrap().map(|e| e.unwrap().path()))
        .find(|p| p.extension().is_some_and(|x| x == "json")).expect("the saved link");
    let open_to_all = std::fs::Permissions::from_mode(0o644);
    let own = std::fs::metadata(&saved).unwrap().permissions();
    let damage: [&dyn Fn(); 2] = [&|| std::fs::write(&saved, "{").unwrap(), &|| std::fs::set_permissions(&saved, open_to_all.clone()).unwrap()];
    for hurt in damage {
        hurt();
        assert!(has_box(&app_data));
        let app = first_run_app(dir.path().join("scripted-node"));
        bootstrap_node_at(app.handle(), app_data.clone()).await;
        let status = app.state::<NodeState>().status_snapshot();
        assert_eq!((status.returning, status.link_unreadable), (Some(true), true));
        assert!(!status.local_setup_needed && status.error.is_some());
        assert!(!calls.exists() && created_node_files(&app_data).is_empty(), "no box is made here");
        std::fs::set_permissions(&saved, own.clone()).unwrap();
    }
}

#[test]
fn an_accepted_link_is_known_by_its_own_kind_only() {
    let dir = tempfile::tempdir().unwrap();
    assert!(!bitsov_app::trust::any(dir.path(), true));
    bitsov_app::trust::acknowledge(dir.path(), "ab", false, false).unwrap();
    assert!(bitsov_app::trust::any(dir.path(), false));
    assert!(!bitsov_app::trust::any(dir.path(), true));
}

#[cfg(unix)]
#[tokio::test(start_paused = true)]
async fn a_slow_box_is_waited_for_and_said_slow_and_never_started_twice() {
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(NodeState::for_api("http://127.0.0.1:1/api/v1"));
    let child = state.spawn_child(&mut box_script(dir.path(), "exec sleep 600")).unwrap();
    let waiting = tokio::spawn({ let state = state.clone(); async move { wait_while_starting(&state).await } });
    while !state.status_snapshot().box_slow { tokio::time::sleep(Duration::from_secs(1)).await; }
    tokio::time::sleep(Duration::from_secs(300)).await;
    assert!(!waiting.is_finished(), "it is still this app's running box");
    let status = state.status_snapshot();
    assert!(status.error.is_none() && !status.box_stopped);
    assert!(status.box_started_here, "this app's own running box");
    assert!(Arc::ptr_eq(state.child.lock().unwrap().as_ref().unwrap(), &child));
    child.kill().unwrap();
    child.wait().unwrap();
    state.record_node_exit(&child, false, false, box_restart::End::Closed);
    assert!(waiting.await.unwrap().is_err());
    let status = state.status_snapshot();
    assert!(!status.box_slow && status.box_stopped);
    assert!(!status.box_started_here, "its process ended");
}

#[cfg(unix)]
#[tokio::test]
async fn a_box_that_ends_by_itself_is_not_ready_and_a_stop_of_ours_is_no_surprise() {
    let dir = tempfile::tempdir().unwrap();
    let state = NodeState::for_api("http://127.0.0.1:1/api/v1");
    *state.ready.lock().unwrap() = true;
    assert!(state.status_snapshot().ready, "no box of ours: nothing changes");
    // A box answers, and this app never started one: it was started some other way.
    assert!(!state.status_snapshot().box_started_here);

    let child = state.spawn_child(&mut box_script(dir.path(), "exit 0")).unwrap();
    child.wait().unwrap();
    assert!(!state.status_snapshot().box_stopped, "not before its exit is recorded");
    state.record_node_exit(&child, false, false, box_restart::End::Closed);
    let status = state.status_snapshot();
    assert!(status.box_stopped);
    assert!(!status.ready, "nothing may be sent through a box that is gone");

    // A refusal the owner is asked about has its own page.
    state.record_node_exit(&child, true, false, box_restart::End::Closed);
    assert!(!state.status_snapshot().box_stopped);

    // A restart of ours: neither while it stops nor after.
    let child = state.spawn_child(&mut box_script(dir.path(), "exec sleep 600")).unwrap();
    assert!(!state.status_snapshot().ready, "a new process is not signed in to yet");
    *state.ready.lock().unwrap() = true;
    state.box_stop_expected.store(true, Ordering::SeqCst);
    child.kill().unwrap();
    child.wait().unwrap();
    state.record_node_exit(&child, false, false, box_restart::End::Closed);
    assert!(!state.status_snapshot().box_stopped);
    assert!(state.stop_for_restart(Duration::from_secs(1)));
    assert!(!state.status_snapshot().box_stopped);
}

/// A setup's first start of its box: its API opens only once the whole node is built, which
/// can take more than a minute. Waited for while its process lives, up to three minutes.
#[cfg(unix)]
#[tokio::test(start_paused = true)]
async fn a_setup_waits_for_its_running_box_past_a_minute_and_then_says_still_starting() {
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(NodeState::for_api("http://127.0.0.1:1/api/v1"));
    let child = state.spawn_child(&mut box_script(dir.path(), "exec sleep 600")).unwrap();
    let began = tokio::time::Instant::now();
    let waiting = tokio::spawn({ let state = state.clone(); async move { wait_for_setup_box(&state, true).await } });
    tokio::time::sleep(Duration::from_secs(70)).await;
    assert!(!waiting.is_finished(), "a minute is not enough for a box that is building itself");
    assert!(state.status_snapshot().setup_box_starting, "the page may say the box is set up");
    tokio::time::sleep(Duration::from_secs(100)).await;
    assert!(!waiting.is_finished());
    assert_eq!(waiting.await.unwrap().unwrap_err(), SETUP_STILL_STARTING);
    assert!(began.elapsed() >= SETUP_WAIT && began.elapsed() < SETUP_WAIT + Duration::from_secs(10));
    assert!(!state.status_snapshot().setup_box_starting);
    assert!(Arc::ptr_eq(state.child.lock().unwrap().as_ref().unwrap(), &child), "nothing was started twice");
    child.kill().unwrap();
    child.wait().unwrap();
}

#[cfg(unix)]
#[tokio::test(start_paused = true)]
async fn a_setup_is_told_at_once_when_its_box_ends_and_its_reason_is_kept() {
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(NodeState::for_api("http://127.0.0.1:1/api/v1"));
    let child = state.spawn_child(&mut box_script(dir.path(), "exec sleep 600")).unwrap();
    let waiting = tokio::spawn({ let state = state.clone(); async move { wait_for_setup_box(&state, false).await } });
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert!(!state.status_snapshot().setup_box_starting, "not committed: never said to be set up");
    child.kill().unwrap();
    child.wait().unwrap();
    state.record_node_exit(&child, false, false, box_restart::End::Port);
    let ended = tokio::time::Instant::now();
    assert!(waiting.await.unwrap().is_err());
    assert!(ended.elapsed() <= Duration::from_secs(2), "not after the whole wait");
    assert_eq!(state.box_keeper.undecided(), Some(box_restart::End::Port));
}
