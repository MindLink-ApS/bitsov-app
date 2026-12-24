use super::*;
use std::os::unix::fs::PermissionsExt;

const BETA: &str = "tech.mindlink.bitsov.beta";

fn fixture(text: &str) -> (tauri::App<tauri::test::MockRuntime>, tempfile::TempDir, PathBuf, PathBuf) {
    fixture_for_identifier(text, BETA)
}

fn fixture_for_identifier(text: &str, identifier: &str) -> (tauri::App<tauri::test::MockRuntime>, tempfile::TempDir, PathBuf, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let node = dir.path().join("node");
    std::fs::create_dir(&node).unwrap();
    let config = node.join("konsensus.toml");
    std::fs::write(&config, text).unwrap();
    let program = dir.path().join("stand-in");
    std::fs::write(&program, "#!/bin/sh\nprintf '%s\\n' \"$@\" >> \"$0.calls\"\n").unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    let mut state = NodeState::for_identifier(identifier);
    state.api_base = "http://localhost:1/api/v1".into();
    *state.test_sidecar.lock().unwrap() = Some(program.clone());
    let app = tauri::test::mock_builder().manage(state)
        .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
    (app, dir, config, program.with_extension("calls"))
}

fn digest(config: &Path) -> Vec<u8> {
    ring::digest::digest(&ring::digest::SHA256, &std::fs::read(config).unwrap()).as_ref().to_vec()
}

fn assert_refused(text: &str, refusal: &str) {
    assert_refused_for(BETA, text, refusal);
}

fn assert_refused_for(identifier: &str, text: &str, refusal: &str) {
    let (app, _dir, config, calls) = fixture_for_identifier(text, identifier);
    let before = digest(&config);
    let result = spawn_node(app.handle(), &config);
    assert!(result.is_err(), "the config must be refused before a child starts");
    let status = serde_json::to_value(app.state::<NodeState>().status_snapshot()).unwrap();
    assert_eq!(status["network_refusal"], refusal);
    assert!(!calls.exists());
    assert_eq!(digest(&config), before);
    assert_eq!(std::fs::read_dir(config.parent().unwrap()).unwrap().count(), 1);
}

#[test]
fn beta_refuses_config_without_network_key() {
    assert_refused("[lightning]\nbackend = 'ldk'\n", "unknown");
}

#[test]
fn beta_refuses_mainnet_config_before_spawn() {
    assert_refused("[lightning]\nbackend = 'ldk'\nnetwork = 'bitcoin'\n", "mainnet");
}

#[test]
fn beta_refuses_allow_mainnet_flag() {
    assert_refused("[lightning]\nbackend = 'ldk'\nnetwork = 'signet'\n[node]\nallow_mainnet = true\n", "mainnet");
}

#[tokio::test]
async fn beta_init_without_network_flag_support_offers_no_local_setup() {
    let (app, _dir, config, calls) = fixture("");
    std::fs::remove_file(&config).unwrap();
    let data_dir = config.parent().unwrap();
    let state = app.state::<NodeState>();
    *state.test_init_network_support.lock().unwrap() = Some(false);
    start_local_node(app.handle(), data_dir, data_dir, None, false).await;
    let status = serde_json::to_value(state.status_snapshot()).unwrap();
    assert_eq!(status["network_refusal"], "local_unavailable");
    assert!(!status["local_setup_needed"].as_bool().unwrap());
    assert!(init_node(app.handle(), data_dir, None).await.is_err());
    assert!(node_setup_local_at(app.handle(), &state, data_dir, true).await.is_err());
    assert!(!calls.exists());
    assert_eq!(std::fs::read_dir(data_dir).unwrap().count(), 0);
}

#[test]
fn beta_refuses_other_or_garbage_network() {
    for network in ["'testnet'", "'regtest'", "'SIGNET'", "''", "42", "'garbage'"] {
        // A `regtest-test` build accepts regtest; see the tests below.
        if network == "'regtest'" && crate::network_policy::REGTEST_TEST_BUILD { continue; }
        let refusal = if network == "42" || network == "''" { "unknown" } else { "other" };
        assert_refused(&format!("[lightning]\nbackend = 'ldk'\nnetwork = {network}\n"), refusal);
    }
    assert_refused("[lightning]\nbackend = 'lnd'\nnetwork = 'signet'\n", "unknown");
    assert_refused("[lightning", "unknown");
    let (app, _dir, config, calls) = fixture("");
    std::fs::remove_file(&config).unwrap();
    assert!(spawn_node(app.handle(), &config).is_err());
    assert!(!calls.exists());
    assert_eq!(serde_json::to_value(app.state::<NodeState>().status_snapshot()).unwrap()["network_refusal"], "unknown");
}

#[tokio::test]
async fn beta_refusal_also_guards_restart_and_attach() {
    let (app, dir, config, calls) = fixture("[lightning]\nbackend='ldk'\nnetwork='bitcoin'\n");
    let before = digest(&config);
    let state = app.state::<NodeState>();
    assert!(start_after_repair(app.handle(), &state, &config).await.is_err());
    assert!(!calls.exists());
    assert_eq!(digest(&config), before);
    attach_external(app.handle(), dir.path(), dev_node::ExternalNode {
        data_dir: config.parent().unwrap().to_path_buf(), config: config.clone(),
    }).await;
    assert_eq!(serde_json::to_value(state.status_snapshot()).unwrap()["network_refusal"], "mainnet");
    assert!(state.pairing.lock().unwrap().is_none());
    assert!(!dir.path().join("external-node").exists());
    assert_eq!(digest(&config), before);
}

#[test]
fn beta_never_writes_node_files() {
    for text in ["[lightning]\nbackend='ldk'\n", "[lightning]\nbackend='ldk'\nnetwork='bitcoin'\n",
        "[lightning]\nbackend='ldk'\nnetwork='signet'\n[node]\nallow_mainnet=true\n",
        "[lightning]\nbackend='ldk'\nnetwork='regtest'\n", "[lightning"] {
        if text.contains("'regtest'") && crate::network_policy::REGTEST_TEST_BUILD { continue; }
        let (app, _dir, config, calls) = fixture(text);
        let before = digest(&config);
        let node_dir = config.parent().unwrap();
        std::fs::set_permissions(&config, std::fs::Permissions::from_mode(0o400)).unwrap();
        std::fs::set_permissions(node_dir, std::fs::Permissions::from_mode(0o500)).unwrap();
        assert!(spawn_node(app.handle(), &config).is_err());
        assert_eq!(digest(&config), before);
        assert!(!calls.exists());
        assert_eq!(std::fs::read_dir(node_dir).unwrap().count(), 1);
        assert_eq!(std::fs::metadata(&config).unwrap().permissions().mode() & 0o777, 0o400);
        assert_eq!(std::fs::metadata(node_dir).unwrap().permissions().mode() & 0o777, 0o500);
        std::fs::set_permissions(node_dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
}

pub(super) struct StatusServer {
    addr: std::net::SocketAddr,
    stopped: Arc<AtomicBool>,
}

impl Drop for StatusServer {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst);
        let _ = std::net::TcpStream::connect(self.addr);
    }
}

fn auth_fixture(network: Option<serde_json::Value>) -> (NodeState, tempfile::TempDir, StatusServer) {
    auth_fixture_with_options(network, mock_node::pairing::PairRoutes::Live, None)
}

type Pause = (Arc<AtomicBool>, Arc<tokio::sync::Notify>);

fn auth_fixture_with_options(network: Option<serde_json::Value>, routes: mock_node::pairing::PairRoutes, pause: Option<Pause>) -> (NodeState, tempfile::TempDir, StatusServer) {
    auth_fixture_controlled(network, routes, pause, Arc::new(ReportControl::default()))
}

#[derive(Clone)]
pub(super) struct ReportReply {
    pub network: Option<serde_json::Value>,
    pub status: u16,
    pub raw: Option<String>,
}

impl ReportReply {
    pub fn network(network: Option<&str>) -> Self {
        Self { network: network.map(serde_json::Value::from), status: 200, raw: None }
    }
}

#[derive(Default)]
pub(super) struct ReportControl {
    pub reply: Mutex<Option<ReportReply>>,
    pub queue: Mutex<std::collections::VecDeque<ReportReply>>,
    pub calls: Mutex<std::collections::BTreeMap<String, usize>>,
    pub probe_401: AtomicBool,
    pub require_latest: AtomicBool,
    pub fail_identity: AtomicBool,
    pub pause: Mutex<Option<Arc<ReportPause>>>,
}

impl ReportControl {
    pub fn count(&self, path: &str) -> usize {
        *self.calls.lock().unwrap().get(path).unwrap_or(&0)
    }
}

#[derive(Default)]
pub(super) struct ReportPause {
    pub arrived: tokio::sync::Notify,
    released: Mutex<bool>,
    wake: std::sync::Condvar,
}

impl ReportPause {
    pub fn release(&self) {
        *self.released.lock().unwrap() = true;
        self.wake.notify_one();
    }

    fn wait(&self) {
        self.arrived.notify_one();
        let (released, timeout) = self.wake.wait_timeout_while(
            self.released.lock().unwrap(), Duration::from_secs(5), |released| !*released,
        ).unwrap();
        assert!(*released && !timeout.timed_out(), "report barrier was not released");
    }
}

pub(super) fn auth_fixture_controlled(network: Option<serde_json::Value>, routes: mock_node::pairing::PairRoutes, pause: Option<Pause>, control: Arc<ReportControl>) -> (NodeState, tempfile::TempDir, StatusServer) {
    auth_fixture_controlled_for_identifier(BETA, network, routes, pause, control)
}

pub(super) fn auth_fixture_controlled_for_identifier(identifier: &str, network: Option<serde_json::Value>, routes: mock_node::pairing::PairRoutes, pause: Option<Pause>, control: Arc<ReportControl>) -> (NodeState, tempfile::TempDir, StatusServer) {
    auth_fixture_controlled_for_state(NodeState::for_identifier(identifier), network, routes, pause, control)
}

pub(super) fn auth_fixture_controlled_for_state(state: NodeState, network: Option<serde_json::Value>, routes: mock_node::pairing::PairRoutes, pause: Option<Pause>, control: Arc<ReportControl>) -> (NodeState, tempfile::TempDir, StatusServer) {
    use std::io::{BufRead, Read, Write};
    let dir = tempfile::tempdir().unwrap();
    let node = test_support::mock(dir.path(), routes, now_unix());
    let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
    let addr = listener.local_addr().unwrap();
    assert_ne!(addr.port(), 3141);
    let stopped = Arc::new(AtomicBool::new(false));
    let stop = stopped.clone();
    let mut state = state;
    state.api_base = format!("http://localhost:{}/api/v1", addr.port());
    *state.external_node.lock().unwrap() = Some(dir.path().to_path_buf());
    let codes = state.printed_codes.clone();
    std::thread::spawn(move || {
        let mut forwarded = 0;
        let mut latest_issued = None;
        for stream in listener.incoming() {
            if stop.load(Ordering::SeqCst) { break; }
            let mut reader = std::io::BufReader::new(stream.unwrap());
            reader.get_mut().set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let parts: Vec<_> = line.split_whitespace().map(str::to_owned).collect();
            if parts.len() < 2 { continue; }
            let (mut length, mut auth) = (0, None);
            loop {
                line.clear(); reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() { break; }
                let (name, value) = line.split_once(':').unwrap();
                if name.eq_ignore_ascii_case("content-length") { length = value.trim().parse().unwrap(); }
                if name.eq_ignore_ascii_case("authorization") { auth = value.trim().strip_prefix("Bearer ").map(str::to_owned); }
            }
            let mut body = vec![0; length]; reader.read_exact(&mut body).unwrap();
            if parts[1].starts_with("/api/v1/pair/challenge") {
                if let Some((hold, arrived)) = &pause {
                    if hold.load(Ordering::SeqCst) {
                        arrived.notify_one();
                        let deadline = Instant::now() + Duration::from_secs(5);
                        while hold.load(Ordering::SeqCst) && Instant::now() < deadline {
                            std::thread::sleep(Duration::from_millis(1));
                        }
                    }
                }
            }
            let path = parts[1].split('?').next().unwrap().trim_start_matches("/api/v1");
            *control.calls.lock().unwrap().entry(path.to_owned()).or_default() += 1;
            let (status, mut body) = if path == "/status" {
                let reply = control.queue.lock().unwrap().pop_front()
                    .or_else(|| control.reply.lock().unwrap().clone())
                    .unwrap_or(ReportReply { network: network.clone(), status: 200, raw: None });
                let mut status = serde_json::json!({"status":"ok", "node_id":mock_node::NODE_ID, "lightning_backend":"ldk"});
                if let Some(network) = &reply.network { status["network"] = network.clone(); }
                let barrier = control.pause.lock().unwrap().take();
                if let Some(barrier) = barrier { barrier.wait(); }
                let code = if control.require_latest.load(Ordering::SeqCst) && auth != latest_issued { 401 } else { reply.status };
                (code, reply.raw.unwrap_or_else(|| status.to_string()))
            } else if path == "/renewal-probe" {
                if control.probe_401.swap(false, Ordering::SeqCst) || auth.is_none() {
                    (401, "{}".into())
                } else { (200, "{}".into()) }
            } else if path == "/identity" && control.fail_identity.load(Ordering::SeqCst) {
                (503, r#"{"error":"unavailable"}"#.into())
            } else if parts[1] == "/api/v1/health" { (200, "{}".into()) }
            else { node.handle(&parts[0], &parts[1], auth.as_deref(), &body) };
            if matches!(path, "/pair/token" | "/auth/local") && status == 200 {
                latest_issued = serde_json::from_str::<serde_json::Value>(&body).ok()
                    .and_then(|value| value.get("token").and_then(|token| token.as_str()).map(str::to_owned));
            }
            if parts[1] == "/api/v1/bootstrap/state" && status == 200 {
                if let Some(network) = &network {
                    let mut value: serde_json::Value = serde_json::from_str(&body).unwrap();
                    value["network"] = network.clone();
                    body = value.to_string();
                }
            }
            let lines = node.stdout_lines();
            for line in lines.iter().skip(forwarded) { codes.record_line(line); }
            forwarded = lines.len();
            write!(reader.get_mut(), "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        }
    });
    (state, dir, StatusServer { addr, stopped })
}

#[tokio::test]
async fn beta_auth_refuses_non_signet_status() {
    for network in [Some("bitcoin"), Some("mainnet"), Some("testnet"), Some("regtest"), None, Some("SIGNET"), Some("garbage")] {
        if network == Some("regtest") && crate::network_policy::REGTEST_TEST_BUILD { continue; }
        let (state, dir, _server) = auth_fixture(network.map(serde_json::Value::from));
        *state.configured_network.lock().unwrap() = Some("signet".into());
        finish_auth(&state, dir.path()).await;
        assert!(!state.status_snapshot().ready, "{network:?}");
        assert!(state.token.lock().unwrap().is_none(), "{network:?}");
        assert!(matches!(*state.auth.lock().unwrap(), AuthMode::Unauthenticated));
        assert_eq!(state.pairing_snapshot().state, "failed");
    }
}

#[tokio::test]
async fn beta_auth_signet_status_ready() {
    let (state, dir, _server) = auth_fixture(Some("signet".into()));
    finish_auth(&state, dir.path()).await;
    assert!(state.status_snapshot().ready, "{:?}", state.status_snapshot().error);
    assert!(state.token.lock().unwrap().is_some());
    assert!(matches!(*state.auth.lock().unwrap(), AuthMode::Paired(_)));
}

/// Regtest is refused unless this is a debug `regtest-test` build. Mainnet is
/// refused either way (`beta_auth_refuses_non_signet_status` runs in both builds).
#[tokio::test]
async fn beta_auth_regtest_status_follows_the_regtest_test_build() {
    let (state, dir, _server) = auth_fixture(Some("regtest".into()));
    finish_auth(&state, dir.path()).await;
    let status = serde_json::to_value(state.status_snapshot()).unwrap();
    assert_eq!(status["regtest_test_build"], crate::network_policy::REGTEST_TEST_BUILD);
    if crate::network_policy::REGTEST_TEST_BUILD {
        assert_eq!(status["ready"], true, "{:?}", status["error"]);
        assert_eq!(status["network_refusal"], "none");
        assert!(matches!(*state.auth.lock().unwrap(), AuthMode::Paired(_)));
    } else {
        assert_eq!(status["ready"], false);
        assert_eq!(status["network_refusal"], "other");
        assert!(state.token.lock().unwrap().is_none());
        assert!(matches!(*state.auth.lock().unwrap(), AuthMode::Unauthenticated));
    }
}

#[test]
fn regtest_config_follows_the_regtest_test_build() {
    let config = "[lightning]\nbackend = 'ldk'\nnetwork = 'regtest'\n";
    if crate::network_policy::REGTEST_TEST_BUILD {
        assert_spawns(BETA, "regtest");
    } else {
        assert_refused(config, "other");
    }
    // Mainnet stays refused in every build.
    assert_refused("[lightning]\nbackend = 'ldk'\nnetwork = 'bitcoin'\n", "mainnet");
}

#[tokio::test]
async fn beta_local_path_requires_verified_local_node() {
    let (state, dir, _server) = auth_fixture(Some("signet".into()));
    *state.external_node.lock().unwrap() = None;
    finish_auth(&state, dir.path()).await;
    assert!(!state.status_snapshot().ready);
    assert!(state.pairing.lock().unwrap().is_none(), "no pairing context or request before local provenance");
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn beta_signet_config_spawns() {
    assert_spawns(BETA, "signet");
}

#[test]
fn product_profile_mainnet_config_unchanged_behaviour() {
    // A `regtest-test` or `mainnet-beta` build restricts every other profile; see the tests below.
    if crate::network_policy::REGTEST_TEST_BUILD || crate::profile::MAINNET_BETA_BUILD { return; }
    assert_spawns("tech.mindlink.bitsov", "bitcoin");
}

/// Desktop identifiers that are unrestricted in a product build.
const OPEN_DESKTOP_IDENTIFIERS: [&str; 2] = ["tech.mindlink.bitsov", "app.bitsov.desktop"];

/// A `regtest-test` build shows the mainnet-refusal note, so every desktop
/// profile, the product one included, must refuse mainnet config before a child starts.
#[cfg(all(debug_assertions, feature = "regtest-test"))]
#[test]
fn regtest_test_build_refuses_mainnet_config_in_every_desktop_profile() {
    for identifier in OPEN_DESKTOP_IDENTIFIERS.into_iter().chain([BETA]) {
        assert!(NodeState::for_profile(crate::profile::AppProfile::for_platform(identifier, false)).network_restricted, "{identifier}");
        for text in ["[lightning]\nbackend = 'ldk'\nnetwork = 'bitcoin'\n", "[lightning]\nbackend = 'ldk'\nnetwork = 'mainnet'\n",
            "[lightning]\nbackend = 'ldk'\nnetwork = 'regtest'\n[node]\nallow_mainnet = true\n"] {
            assert_refused_for(identifier, text, "mainnet");
        }
        assert_refused_for(identifier, "[lightning]\nbackend = 'ldk'\nnetwork = 'testnet'\n", "other");
        assert_spawns(identifier, "regtest");
        assert_spawns(identifier, "signet");
    }
}

#[cfg(all(debug_assertions, feature = "regtest-test"))]
fn desktop_fixture(identifier: &str, network: &str, control: Arc<ReportControl>) -> (NodeState, tempfile::TempDir, StatusServer) {
    let state = NodeState::for_profile(crate::profile::AppProfile::for_platform(identifier, false));
    auth_fixture_controlled_for_state(state, Some(network.into()), mock_node::pairing::PairRoutes::Live, None, control)
}

/// Reported network and wallet dispatch on the product desktop profile.
#[cfg(all(debug_assertions, feature = "regtest-test"))]
#[tokio::test]
async fn regtest_test_build_refuses_reported_mainnet_and_wallet_on_the_product_desktop_profile() {
    for identifier in OPEN_DESKTOP_IDENTIFIERS {
        for network in ["bitcoin", "mainnet"] {
            let control = Arc::new(ReportControl::default());
            let (state, dir, _server) = desktop_fixture(identifier, network, control.clone());
            finish_auth(&state, dir.path()).await;
            let status = serde_json::to_value(state.status_snapshot()).unwrap();
            assert_eq!(status["ready"], false, "{identifier} {network}");
            assert_eq!(status["network_refusal"], "mainnet", "{identifier} {network}");
            assert!(state.token.lock().unwrap().is_none(), "{identifier} {network}");
            assert_no_wallet_dispatch(&state, &control).await;
        }
        for network in ["regtest", "signet"] {
            let (state, dir, _server) = desktop_fixture(identifier, network, Arc::new(ReportControl::default()));
            finish_auth(&state, dir.path()).await;
            let status = serde_json::to_value(state.status_snapshot()).unwrap();
            assert_eq!(status["ready"], true, "{identifier} {network}: {:?}", status["error"]);
            assert_eq!(status["regtest_test_build"], true);
        }
    }
}

/// The product desktop profile keeps its unrestricted behaviour without the feature.
#[cfg(not(any(feature = "regtest-test", feature = "mainnet-beta")))]
#[test]
fn product_desktop_profile_is_unrestricted_without_the_feature() {
    for identifier in OPEN_DESKTOP_IDENTIFIERS {
        assert!(!NodeState::for_profile(crate::profile::AppProfile::for_platform(identifier, false)).network_restricted, "{identifier}");
    }
}

fn assert_spawns(identifier: &str, network: &str) {
    let (app, _dir, config, calls) = fixture_for_identifier(
        &format!("[lightning]\nbackend='ldk'\nnetwork='{network}'\n"), identifier);
    let before = digest(&config);
    spawn_node(app.handle(), &config).unwrap();
    let state = app.state::<NodeState>();
    let child = state.child.lock().unwrap().clone().unwrap();
    child.wait().unwrap();
    let args = std::fs::read_to_string(&calls).unwrap();
    assert_eq!(args.lines().filter(|arg| *arg == "start").count(), 1);
    assert_eq!(serde_json::to_value(state.status_snapshot()).unwrap()["network_refusal"], "none");
    assert_eq!(digest(&config), before);
}

#[tokio::test]
async fn beta_init_passes_network_signet_when_supported() {
    let (app, _dir, config, calls) = fixture("");
    std::fs::remove_file(&config).unwrap();
    let state = app.state::<NodeState>();
    *state.test_init_network_support.lock().unwrap() = Some(true);
    init_node(app.handle(), config.parent().unwrap(), None).await.unwrap();
    let args = std::fs::read_to_string(&calls).unwrap();
    assert_eq!(args.lines().collect::<Vec<_>>(), ["init", "--dir", config.parent().unwrap().to_str().unwrap(), "--non-interactive", "--tier", "full", "--network", "signet"]);
    local_owner::write_bootstrap_config_for_network(&config, "signet").unwrap();
    let value: toml::Value = toml::from_str(&std::fs::read_to_string(&config).unwrap()).unwrap();
    assert_eq!(value["lightning"]["network"].as_str(), Some("signet"));
    assert_eq!(value["lightning"]["esplora_url"].as_str(), Some("https://mempool.space/signet/api"));
    assert_eq!(value["lightning"]["esplora_url_fallback"].as_str(), Some("https://blockstream.info/signet/api"));
    assert_eq!(value["chain"]["api_url"].as_str(), Some("https://mempool.space/signet"));
    assert_eq!(value["chain"]["esplora_url_fallback"].as_str(), Some("https://blockstream.info/signet"));
}

#[tokio::test]
async fn product_init_passes_network_signet() {
    let (app, _dir, config, calls) = fixture_for_identifier("", "tech.mindlink.bitsov");
    std::fs::remove_file(&config).unwrap();
    init_node(app.handle(), config.parent().unwrap(), None).await.unwrap();
    let args = std::fs::read_to_string(&calls).unwrap();
    assert_eq!(args.lines().collect::<Vec<_>>(), ["init", "--dir", config.parent().unwrap().to_str().unwrap(), "--non-interactive", "--tier", "full", "--network", "signet"]);
}

#[test]
fn beta_identifier_exact_match() {
    for identifier in [BETA, "tech.mindlink.bitsov.remotetest"] {
        let profile = crate::profile::AppProfile::for_identifier(identifier);
        assert!(profile.signet_only());
        assert_eq!(profile.keychain_service("service"), format!("{identifier}.service"));
    }
    for identifier in ["tech.mindlink.bitsov", "tech.mindlink.bitsov.beta.extra", "tech.mindlink.bitsov.betax", "TECH.MINDLINK.BITSOV.BETA"] {
        let profile = crate::profile::AppProfile::for_identifier(identifier);
        assert_eq!(profile.signet_only(), crate::network_policy::REGTEST_TEST_BUILD, "{identifier}");
        assert_eq!(profile.keychain_service("service"), "service");
    }
}

#[test]
fn product_bootstrap_config_byte_identical() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("konsensus.toml");
    local_owner::write_bootstrap_config_with_hub(&config, "signet", None).unwrap();
    let root = std::fs::canonicalize(dir.path()).unwrap();
    let product = include_str!("bootstrap-product.toml").replace("NODE_DIRECTORY", root.to_str().unwrap());
    // The one line an older bundled box would refuse is left out for it.
    let expected = if local_owner::call_cap_for_this_build() { product.clone() } else { product.replace("max_renewed_call_minutes = 60\n", "") };
    assert_eq!(std::fs::read_to_string(&config).unwrap(), expected);
    std::fs::remove_file(&config).unwrap();
    local_owner::write_bootstrap_config_full(&config, "signet", None, false, true).unwrap();
    assert_eq!(std::fs::read_to_string(&config).unwrap(), product);
}

const TEST_HUB: local_owner::BuildStarterHub = local_owner::BuildStarterHub {
    node_id: "1111111111111111111111111111111111111111111111111111111111111111",
    addr: "192.0.2.10:9736",
    ln_pubkey: "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
    ln_addr: "hub.example:9735",
};

fn bootstrap_value(network: &str, hub: Option<&local_owner::BuildStarterHub>) -> toml::Value {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("konsensus.toml");
    local_owner::write_bootstrap_config_with_hub(&config, network, hub).unwrap();
    toml::from_str(&std::fs::read_to_string(&config).unwrap()).unwrap()
}

#[test]
fn a_signet_box_of_a_hub_build_is_given_that_starter_hub() {
    let value = bootstrap_value("signet", Some(&TEST_HUB));
    let starter = &value["starter"];
    assert_eq!(starter["enabled"].as_bool(), Some(true));
    assert_eq!(starter["allow_mainnet"].as_bool(), Some(false));
    assert_eq!(starter["hub_node_id"].as_str(), Some(TEST_HUB.node_id));
    // The node counts the hub as configured only if it is a whitelisted peer...
    let peers = value["peers"].as_array().unwrap();
    assert_eq!(peers.len(), 1);
    assert_eq!(peers[0]["node_id"].as_str(), Some(TEST_HUB.node_id));
    assert_eq!(peers[0]["addr"].as_str(), Some(TEST_HUB.addr));
    assert_eq!(peers[0]["auto_connect"].as_bool(), Some(true));
    // ...and the selected Lightning liquidity provider.
    let liquidity = &value["lightning"]["liquidity"];
    assert_eq!(liquidity["enabled"].as_bool(), Some(true));
    assert_eq!(liquidity["selected_provider"].as_str(), Some(TEST_HUB.ln_pubkey));
    let providers = liquidity["providers"].as_array().unwrap();
    assert_eq!(providers.len(), 1);
    assert_eq!(providers[0]["node_id"].as_str(), Some(TEST_HUB.ln_pubkey));
    assert_eq!(providers[0]["address"].as_str(), Some(TEST_HUB.ln_addr));
    assert_eq!(providers[0]["trust_no_reserve"].as_bool(), Some(true));
    // Everything else is the product template.
    let mut plain = bootstrap_value("signet", None);
    let mut given = value.clone();
    for v in [&mut plain, &mut given] {
        let table = v.as_table_mut().unwrap();
        table.remove("starter");
        table.remove("peers");
        table["lightning"].as_table_mut().unwrap().remove("liquidity");
        table["identity"].as_table_mut().unwrap().remove("mnemonic_file");
        for (section, key) in [("storage", "path"), ("backup", "scb_dir"), ("api", "audit_log_path")] {
            table[section].as_table_mut().unwrap().remove(key);
        }
    }
    assert_eq!(given, plain);
}

#[test]
fn a_mainnet_box_is_never_given_a_starter_hub() {
    let value = bootstrap_value("bitcoin", Some(&TEST_HUB));
    assert_eq!(value["starter"]["enabled"].as_bool(), Some(false));
    assert_eq!(value["starter"]["hub_node_id"].as_str(), Some(""));
    assert!(value.get("peers").is_none());
    assert!(value["lightning"].get("liquidity").is_none());
}

/// A new signet box opens its door with a price: anyone holding its card can
/// reach it by paying its own first-contact price, with no contact list on both
/// sides. The node admits such a stranger only on a settled payment, so the
/// config must keep settlement checking on or the node refuses to start.
#[test]
fn a_signet_box_opens_its_door_with_a_price() {
    for hub in [None, Some(&TEST_HUB)] {
        let value = bootstrap_value("signet", hub);
        assert_eq!(value.get("admission_mode").and_then(|v| v.as_str()), Some("price_open"), "hub: {}", hub.is_some());
        assert_eq!(value["payment_gate"]["verify_lightning_settlement"].as_bool(), Some(true));
    }
}

/// Mainnet keeps the node's own default (contacts only) until that is decided.
#[test]
fn a_mainnet_box_keeps_the_nodes_closed_door() {
    for hub in [None, Some(&TEST_HUB)] {
        assert!(bootstrap_value("bitcoin", hub).get("admission_mode").is_none());
    }
}

/// The config the node-default drift guard compares (no hub) is what a box of this build gets,
/// apart from the hub's own sections. Holds in a build with a hub and in one without.
#[test]
fn the_drift_checked_config_is_the_shipped_one_without_the_hub() {
    for network in ["signet", "bitcoin"] {
        let dir = tempfile::tempdir().unwrap();
        let (shipped, checked) = (dir.path().join("shipped.toml"), dir.path().join("checked.toml"));
        local_owner::write_bootstrap_config_for_network(&shipped, network).unwrap();
        local_owner::write_bootstrap_config_with_hub(&checked, network, None).unwrap();
        let read = |p: &std::path::Path| -> toml::Value { toml::from_str(&std::fs::read_to_string(p).unwrap()).unwrap() };
        let (mut shipped, checked) = (read(&shipped), read(&checked));
        let has_hub = local_owner::build_starter_hub().is_some() && network == "signet";
        assert_eq!(shipped.get("peers").is_some(), has_hub, "{network}");
        assert_eq!(shipped["lightning"].get("liquidity").is_some(), has_hub, "{network}");
        let table = shipped.as_table_mut().unwrap();
        table.remove("peers");
        table["lightning"].as_table_mut().unwrap().remove("liquidity");
        table.insert("starter".into(), checked["starter"].clone());
        assert_eq!(shipped, checked, "{network}");
    }
}

#[test]
fn the_box_config_uses_this_builds_starter_hub() {
    let dir = tempfile::tempdir().unwrap();
    let (built, checked) = (dir.path().join("built.toml"), dir.path().join("checked.toml"));
    local_owner::write_bootstrap_config_for_network(&built, "signet").unwrap();
    local_owner::write_bootstrap_config_with_hub(&checked, "signet", local_owner::build_starter_hub().as_ref()).unwrap();
    assert_eq!(std::fs::read_to_string(built).unwrap(), std::fs::read_to_string(checked).unwrap());
    // A build with the starter balance on always has a hub (build.rs stops one without).
    assert_eq!(local_owner::build_starter_hub().is_some(), option_env!("VITE_STARTER_BALANCE") == Some("1"));
}

#[test]
fn explicit_bitcoin_bootstrap_is_not_the_product_template() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("konsensus.toml");
    local_owner::write_bootstrap_config_for_network(&config, "bitcoin").unwrap();
    let value: toml::Value = toml::from_str(&std::fs::read_to_string(&config).unwrap()).unwrap();
    assert_eq!(value["lightning"]["network"].as_str(), Some("bitcoin"));
    assert_eq!(value["lightning"]["esplora_url"].as_str(), Some("https://blockstream.info/api"));
    assert_eq!(value["lightning"]["esplora_url_fallback"].as_str(), Some("https://mempool.space/api"));
    assert_eq!(value["chain"]["api_url"].as_str(), Some("https://blockstream.info"));
    assert_eq!(value["chain"]["esplora_url_fallback"].as_str(), Some("https://mempool.space"));
    let root = std::fs::canonicalize(dir.path()).unwrap();
    let product = include_str!("bootstrap-product.toml").replace("NODE_DIRECTORY", root.to_str().unwrap());
    assert_ne!(std::fs::read_to_string(config).unwrap(), product);
}

#[test]
fn bootstrap_requires_an_explicit_supported_network() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("konsensus.toml");
    for network in ["", "unknown", "SIGNET"] {
        assert!(local_owner::write_bootstrap_config_for_network(&config, network).is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}

#[test]
fn beta_refuses_unreadable_config() {
    let (app, _dir, config, calls) = fixture("[lightning]\nbackend='ldk'\nnetwork='signet'\n");
    let before = digest(&config);
    std::fs::set_permissions(&config, std::fs::Permissions::from_mode(0o000)).unwrap();
    let result = spawn_node(app.handle(), &config);
    assert_eq!(std::fs::metadata(&config).unwrap().permissions().mode() & 0o777, 0o000);
    std::fs::set_permissions(&config, std::fs::Permissions::from_mode(0o600)).unwrap();
    assert!(result.is_err());
    assert!(!calls.exists());
    assert_eq!(digest(&config), before);
}

#[tokio::test]
async fn beta_bootstrap_refuses_unverified_network_before_identity_setup() {
    for network in [None, Some("bitcoin"), Some("SIGNET"), Some("regtest")] {
        if network == Some("regtest") && crate::network_policy::REGTEST_TEST_BUILD { continue; }
        let (state, dir, _server) = auth_fixture_with_options(network.map(serde_json::Value::from), mock_node::pairing::PairRoutes::Bootstrap, None);
        finish_auth(&state, dir.path()).await;
        assert!(!state.status_snapshot().ready);
        assert!(state.token.lock().unwrap().is_none(), "{network:?}");
        assert!(matches!(*state.auth.lock().unwrap(), AuthMode::Unauthenticated));
        assert_eq!(state.pairing_snapshot().state, "failed");
    }
}

#[tokio::test]
async fn beta_bootstrap_signet_can_reach_setup_without_live_readiness() {
    let (state, dir, _server) = auth_fixture_with_options(Some("signet".into()), mock_node::pairing::PairRoutes::Bootstrap, None);
    finish_auth(&state, dir.path()).await;
    assert!(!state.status_snapshot().ready);
    assert!(state.token.lock().unwrap().is_some());
    assert_eq!(state.pairing_snapshot().bootstrap.as_deref(), Some("bootstrap"));
    assert_eq!(state.pairing_snapshot().state, "paired");
}

#[tokio::test]
async fn beta_restart_adoption_requires_reported_signet() {
    for network in [None, Some("bitcoin"), Some("regtest"), Some("signet")] {
        let (state, dir, _server) = auth_fixture(network.map(serde_json::Value::from));
        authenticate(&state, dir.path()).await.unwrap();
        let result = adopt_matching_identity(&state, mock_node::NODE_ID).await;
        let accepted = network == Some("signet")
            || (network == Some("regtest") && crate::network_policy::REGTEST_TEST_BUILD);
        if accepted { assert!(result.unwrap(), "{network:?}"); }
        else {
            assert!(!matches!(result, Ok(true)), "{network:?}");
            assert!(!state.status_snapshot().ready);
            assert!(state.token.lock().unwrap().is_none());
        }
    }
}

#[tokio::test]
async fn beta_network_refusal_fences_a_buffered_refresh() {
    let hold = Arc::new(AtomicBool::new(false));
    let arrived = Arc::new(tokio::sync::Notify::new());
    let (state, dir, _server) = auth_fixture_with_options(Some("signet".into()), mock_node::pairing::PairRoutes::Live, Some((hold.clone(), arrived.clone())));
    finish_auth(&state, dir.path()).await;
    assert!(state.status_snapshot().ready);
    hold.store(true, Ordering::SeqCst);
    let refresh = refresh_paired(&state);
    tokio::pin!(refresh);
    tokio::select! {
        _ = arrived.notified() => {},
        result = &mut refresh => panic!("refresh ended before the held reply: {result:?}"),
        _ = tokio::time::sleep(Duration::from_secs(5)) => panic!("refresh did not reach the server"),
    }
    state.refuse_network(crate::network_policy::NetworkRefusal::Mainnet);
    hold.store(false, Ordering::SeqCst);
    assert!(refresh.await.is_err());
    assert!(state.token.lock().unwrap().is_none());
    assert!(matches!(*state.auth.lock().unwrap(), AuthMode::Unauthenticated));
    assert!(!state.status_snapshot().ready);
}

#[tokio::test]
async fn beta_remote_desktop_startup_resolves_without_local_creation() {
    let state = NodeState::for_identifier(BETA);
    let dir = tempfile::tempdir().unwrap();
    assert!(state.local_startup.load(Ordering::SeqCst));
    assert!(bootstrap_remote_desktop_at(&state, dir.path()).await.is_err());
    assert!(!state.local_startup.load(Ordering::SeqCst));
    assert_eq!(serde_json::to_value(state.status_snapshot()).unwrap()["network_refusal"], "local_unavailable");
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[tokio::test]
async fn beta_signet_bootstrap_replaces_an_old_refusal() {
    let (state, dir, _server) = auth_fixture_with_options(Some("signet".into()), mock_node::pairing::PairRoutes::Bootstrap, None);
    state.refuse_network(crate::network_policy::NetworkRefusal::Mainnet);
    state.reset_network_policy();
    assert_eq!(serde_json::to_value(state.status_snapshot()).unwrap()["network_refusal"], "none");
    assert!(!state.status_snapshot().ready);
    finish_auth(&state, dir.path()).await;
    assert_eq!(state.pairing_snapshot().bootstrap.as_deref(), Some("bootstrap"));
    assert_eq!(serde_json::to_value(state.status_snapshot()).unwrap()["network_refusal"], "none");
}

/// A phone build of the product app paired to a node that reports mainnet.
fn phone_fixture(control: Arc<ReportControl>) -> (NodeState, tempfile::TempDir, StatusServer) {
    let state = NodeState::for_profile(crate::profile::AppProfile::for_platform("tech.mindlink.bitsov", true));
    assert!(state.network_restricted);
    auth_fixture_controlled_for_state(state, Some("bitcoin".into()), mock_node::pairing::PairRoutes::Live, None, control)
}

/// The phone path the simulator uses: regtest only in a `regtest-test` build;
/// mainnet refused in every build.
#[tokio::test]
async fn phone_regtest_follows_the_regtest_test_build_and_mainnet_stays_refused() {
    for (network, accepted) in [("regtest", crate::network_policy::REGTEST_TEST_BUILD), ("bitcoin", false), ("mainnet", false), ("signet", true)] {
        let state = NodeState::for_profile(crate::profile::AppProfile::for_platform("tech.mindlink.bitsov", true));
        assert!(state.network_restricted);
        let (state, dir, _server) = auth_fixture_controlled_for_state(state, Some(network.into()), mock_node::pairing::PairRoutes::Live, None, Arc::new(ReportControl::default()));
        finish_auth(&state, dir.path()).await;
        let status = serde_json::to_value(state.status_snapshot()).unwrap();
        assert_eq!(status["ready"], accepted, "{network}: {:?}", status["error"]);
        let refusal = match (accepted, network) { (true, _) => "none", (false, "regtest") => "other", _ => "mainnet" };
        assert_eq!(status["network_refusal"], refusal, "{network}");
    }
}

async fn assert_no_wallet_dispatch(state: &NodeState, control: &ReportControl) {
    assert!(do_invoice_create(state, 1_000, "", 3600).await.is_err());
    assert_eq!(control.count("/payments/invoice"), 0, "no wallet request may reach an unverified node");
}

#[tokio::test]
async fn phone_identity_failure_keeps_wallet_requests_off_the_node() {
    let control = Arc::new(ReportControl::default());
    control.fail_identity.store(true, Ordering::SeqCst);
    let (state, dir, _server) = phone_fixture(control.clone());
    finish_auth(&state, dir.path()).await;
    assert_eq!(control.count("/identity"), 1);
    assert_eq!(control.count("/status"), 0, "the network check never ran");
    assert!(!state.status_snapshot().ready);
    assert_no_wallet_dispatch(&state, &control).await;
}

#[tokio::test]
async fn phone_wallet_requests_wait_for_the_network_check() {
    let control = Arc::new(ReportControl::default());
    let (state, dir, _server) = phone_fixture(control.clone());
    authenticate(&state, dir.path()).await.unwrap();
    assert!(state.token.lock().unwrap().is_some());
    assert_eq!(control.count("/status"), 0, "the network check has not run yet");
    assert_no_wallet_dispatch(&state, &control).await;
}

#[tokio::test]
async fn beta_new_credential_does_not_inherit_an_earlier_network_check() {
    let control = Arc::new(ReportControl::default());
    let (state, dir, _server) = auth_fixture_controlled(Some("signet".into()), mock_node::pairing::PairRoutes::Live, None, control.clone());
    finish_auth(&state, dir.path()).await;
    assert!(state.status_snapshot().ready);
    authenticate(&state, dir.path()).await.unwrap();
    assert!(state.token.lock().unwrap().is_some());
    assert_no_wallet_dispatch(&state, &control).await;
}

#[tokio::test]
async fn beta_verified_signet_session_still_reaches_wallet_routes() {
    let control = Arc::new(ReportControl::default());
    let (state, dir, _server) = auth_fixture_controlled(Some("signet".into()), mock_node::pairing::PairRoutes::Live, None, control.clone());
    finish_auth(&state, dir.path()).await;
    assert!(state.status_snapshot().ready);
    let _ = do_invoice_create(&state, 1_000, "", 3600).await;
    assert_eq!(control.count("/payments/invoice"), 1);
}

async fn file_read_after(reauthenticate: bool) -> usize {
    let control = Arc::new(ReportControl::default());
    let (state, dir, _server) = auth_fixture_controlled(Some("signet".into()), mock_node::pairing::PairRoutes::Live, None, control.clone());
    finish_auth(&state, dir.path()).await;
    assert!(state.status_snapshot().ready);
    if reauthenticate { authenticate(&state, dir.path()).await.unwrap(); }
    let _ = read_file_blob(&state, "f1").await;
    control.count("/files/f1")
}

#[tokio::test]
async fn beta_direct_reads_wait_for_the_network_check_of_a_new_credential() {
    assert_eq!(file_read_after(false).await, 1, "a checked session reaches the node");
    assert_eq!(file_read_after(true).await, 0, "a new credential reads nothing before its network check");
}

/// Answers every request with 200 and records the credential each one carried.
fn bearer_recorder() -> (String, Arc<Mutex<Vec<Option<String>>>>) {
    use std::io::{BufRead, Read, Write};
    let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
    let base = format!("http://localhost:{}/api/v1", listener.local_addr().unwrap().port());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let record = seen.clone();
    std::thread::spawn(move || for stream in listener.incoming() {
        let Ok(stream) = stream else { break };
        let mut reader = std::io::BufReader::new(stream);
        let (mut line, mut length, mut auth) = (String::new(), 0, None);
        if reader.read_line(&mut line).is_err() { continue; }
        loop {
            line.clear();
            if reader.read_line(&mut line).is_err() || line == "\r\n" || line.is_empty() { break; }
            let Some((name, value)) = line.split_once(':') else { continue };
            if name.eq_ignore_ascii_case("content-length") { length = value.trim().parse().unwrap_or(0); }
            if name.eq_ignore_ascii_case("authorization") { auth = value.trim().strip_prefix("Bearer ").map(str::to_owned); }
        }
        let mut body = vec![0; length];
        let _ = reader.read_exact(&mut body);
        record.lock().unwrap().push(auth);
        let _ = write!(reader.get_mut(), "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
    });
    (base, seen)
}

/// A credential replaced right after a request passed its network check must
/// not ride that check: the request carries the checked credential or nothing.
#[tokio::test]
async fn beta_request_never_carries_a_credential_replaced_after_its_network_check() {
    let (base, seen) = bearer_recorder();
    let mut state = NodeState::for_identifier(BETA);
    assert!(state.network_restricted);
    state.api_base = base;
    *state.token.lock().unwrap() = Some("tok.checked".into());
    let epoch = *state.network_auth_epoch.lock().unwrap();
    *state.network_verified.lock().unwrap() = Some(epoch);

    // Stop the request after its network check, before dispatch.
    let (arrived, release) = pause_points::arm(&state.api_base, "after_network_check");
    let request = call_api(&state, reqwest::Method::POST, "/payments/invoice", Some(serde_json::json!({})));
    tokio::pin!(request);
    tokio::select! {
        _ = arrived.notified() => {},
        result = &mut request => panic!("the request ended before its network check: {result:?}"),
    }
    // A new sign-in publishes its credential as `authenticate` does: under the
    // network authority, the old check is cleared and the new credential set.
    {
        let _authority = state.network_auth_epoch.lock().unwrap();
        *state.network_verified.lock().unwrap() = None;
        *state.token.lock().unwrap() = Some("tok.unchecked".into());
    }
    release.notify_one();
    let _ = request.await;
    assert!(
        !seen.lock().unwrap().iter().any(|auth| auth.as_deref() == Some("tok.unchecked")),
        "a credential that never passed a network check reached the node",
    );
    assert_eq!(*seen.lock().unwrap(), [Some("tok.checked".to_owned())], "the request carries the credential it checked");

    // The new credential is refused until its own check passes; nothing is sent.
    let sent = seen.lock().unwrap().len();
    assert_eq!(
        call_api(&state, reqwest::Method::POST, "/payments/invoice", Some(serde_json::json!({}))).await,
        Err(NETWORK_UNCHECKED.into()),
    );
    assert_eq!(seen.lock().unwrap().len(), sent);
}

/// A network report taken before a new sign-in cannot approve the new
/// credential: it waits for its own identity and network checks.
#[tokio::test]
async fn beta_earlier_network_report_never_approves_a_replacement_credential() {
    let control = Arc::new(ReportControl::default());
    let (state, dir, _server) = auth_fixture_controlled(Some("signet".into()), mock_node::pairing::PairRoutes::Live, None, control.clone());

    // The first sign-in's report is read, then held before it is accepted.
    let (arrived, release) = pause_points::arm(&state.api_base, "before_report_accept");
    let first = finish_auth(&state, dir.path());
    tokio::pin!(first);
    tokio::select! {
        _ = arrived.notified() => {},
        () = &mut first => panic!("the first sign-in finished before its report was accepted"),
    }
    assert_eq!(control.count("/status"), 1);
    // A second sign-in publishes its credential while that report waits.
    authenticate(&state, dir.path()).await.unwrap();
    assert!(state.token.lock().unwrap().is_some());
    release.notify_one();
    first.await;

    assert!(!state.status_snapshot().ready, "an earlier report made the new credential ready");
    assert_no_wallet_dispatch(&state, &control).await;
    // Its own report then approves it.
    require_signet_report(&state, false).await.unwrap();
    let _ = do_invoice_create(&state, 1_000, "", 3600).await;
    assert_eq!(control.count("/payments/invoice"), 1);
}

#[path = "beta_network_renewal_tests.rs"]
pub(super) mod renewal_tests;

/// A new box gets the beta `[spend]` keys only under the flag and only when the
/// bundled box takes them. Tied to the pin itself: when scripts/fetch-node-sidecar.sh
/// moves to v0.3.0-rc28 or later, a beta build writes them with no other change.
#[test]
fn spend_keys_follow_the_pinned_box_version() {
    use crate::box_version::{box_takes_spend_keys, pinned_node_tag};
    let tag = pinned_node_tag(include_str!("../../scripts/fetch-node-sidecar.sh")).expect("the script pins a tag");
    assert_eq!(local_owner::PINNED_NODE_TAG, tag, "build.rs reads the same pin");
    assert_eq!(local_owner::spend_keys_for_this_build(), crate::budget::beta_spend_limits() && box_takes_spend_keys(tag));
    for (tag, takes) in [("v0.3.0-rc25", false), ("v0.3.0-rc27", false), ("v0.3.0-rc28", true), ("v0.3.0-rc31", true),
        ("v0.3.0", true), ("v0.3.1", true), ("v0.4.0-rc1", true), ("v0.2.9", false), ("v0.3.0-beta28", false), ("", false), ("rc28", false)] {
        assert_eq!(box_takes_spend_keys(tag), takes, "{tag}");
        // The call limit's key came one candidate earlier.
        assert_eq!(crate::box_version::box_takes_call_cap(tag), takes || tag == "v0.3.0-rc27", "{tag}");
    }
    let dir = tempfile::tempdir().unwrap();
    let read = |p: &std::path::Path| -> toml::Value { toml::from_str(&std::fs::read_to_string(p).unwrap()).unwrap() };
    for network in ["signet", "bitcoin"] {
        let (with, without) = (dir.path().join(format!("{network}-with.toml")), dir.path().join(format!("{network}-without.toml")));
        local_owner::write_bootstrap_config_full(&with, network, None, true, false).unwrap();
        local_owner::write_bootstrap_config_full(&without, network, None, false, false).unwrap();
        assert!(read(&without).get("spend").is_none(), "{network}");
        let text = std::fs::read_to_string(&with).unwrap();
        // Never the mainnet switch: real money needs the owner's own act at the box.
        assert!(!text.contains("allow_on_mainnet"), "{network}");
        if network == "bitcoin" {
            // Raised keys on a mainnet box need that switch, so a mainnet box gets no
            // [spend] at all and keeps the node's defaults.
            assert!(read(&with).get("spend").is_none(), "a mainnet box never gets raised bounds from this app");
            continue;
        }
        let spend = read(&with)["spend"].clone();
        assert_eq!(spend["max_per_payment_sats"].as_integer(), Some(6_010));
        assert_eq!(spend["max_daily_sats"].as_integer(), Some(12_500));
        assert_eq!(spend["max_weekly_sats"].as_integer(), Some(25_000));
        assert_eq!(spend["breaker_sats_per_10_minutes"].as_integer(), Some(12_100));
        assert_eq!(spend.as_table().unwrap().len(), 4, "{network}");
    }
    // The box's reported bounds for exactly these keys are its hard maximums.
    assert_eq!(grant::SpendBounds::HARD_MAX.per_payment_max_msat, 6_010_000);
    assert_eq!(grant::SpendBounds::HARD_MAX.max_msat_per_10_minutes, 12_100_000);
    // The section loads on the box by its own rules (konsensus-api SpendBounds::from_sats):
    // each above zero and within its maximum, per payment ≤ day ≤ week, and a raised
    // per-payment bound with a breaker at least as large. The box then reports these.
    let s = local_owner::spend_section("signet").unwrap();
    let k = |key: &str| s[key].as_u64().unwrap() * 1_000;
    let reported = grant::SpendBounds {
        per_payment_max_msat: k("max_per_payment_sats").min(k("max_daily_sats")),
        daily_max_msat: k("max_daily_sats"),
        weekly_max_msat: k("max_weekly_sats").min(k("max_daily_sats") * 7),
        max_msat_per_10_minutes: k("breaker_sats_per_10_minutes"),
    };
    assert_eq!(reported, grant::SpendBounds::BETA);
    assert!(reported.max_msat_per_10_minutes >= reported.per_payment_max_msat);
    assert!(reported.daily_max_msat < reported.weekly_max_msat, "the day is its own number");
    let body = serde_json::json!({ "spend_bounds": reported }).to_string();
    assert_eq!(grant::parse_spend_bounds(&body), Some(reported));
}

// ---- the mainnet beta profile -------------------------------------------------

const MAINNET_BETA: &str = "tech.mindlink.bitsov.mainnetbeta";

/// The mainnet beta profile as a `mainnet-beta` build selects it.
fn mainnet_state() -> NodeState {
    let state = NodeState::for_profile(crate::profile::Profile::for_build(MAINNET_BETA, false, true));
    assert!(state.network_restricted && state.mainnet_only && state.remote_only);
    state
}

/// The fixture's mock node pairs over the local route; the network check that
/// follows is the same for a remote pairing.
fn paired_locally(state: NodeState) -> NodeState {
    state.remote_mode.store(false, Ordering::SeqCst);
    state
}

fn mainnet_fixture(network: Option<&str>, control: Arc<ReportControl>) -> (NodeState, tempfile::TempDir, StatusServer) {
    auth_fixture_controlled_for_state(paired_locally(mainnet_state()), network.map(serde_json::Value::from), mock_node::pairing::PairRoutes::Live, None, control)
}

#[tokio::test]
async fn mainnet_profile_accepts_a_mainnet_node() {
    for network in ["bitcoin", "mainnet"] {
        let control = Arc::new(ReportControl::default());
        let (state, dir, _server) = mainnet_fixture(Some(network), control.clone());
        finish_auth(&state, dir.path()).await;
        let status = serde_json::to_value(state.status_snapshot()).unwrap();
        assert_eq!(status["ready"], true, "{network}: {:?}", status["error"]);
        assert_eq!(status["network_refusal"], "none");
        assert_eq!(status["mainnet_beta"], true);
        let _ = do_invoice_create(&state, 1_000, "", 3600).await;
        assert_eq!(control.count("/payments/invoice"), 1, "{network}: a checked mainnet session reaches wallet routes");
    }
}

#[tokio::test]
async fn mainnet_profile_refuses_every_other_network_before_any_wallet_request() {
    for (network, refusal) in [(Some("signet"), "not_mainnet"), (Some("regtest"), "not_mainnet"), (Some("testnet"), "not_mainnet"),
        (Some("SIGNET"), "unknown"), (Some("BITCOIN"), "unknown"), (None, "unknown")] {
        let control = Arc::new(ReportControl::default());
        let (state, dir, _server) = mainnet_fixture(network, control.clone());
        finish_auth(&state, dir.path()).await;
        let status = serde_json::to_value(state.status_snapshot()).unwrap();
        assert_eq!(status["ready"], false, "{network:?}");
        assert_eq!(status["network_refusal"], refusal, "{network:?}");
        assert!(state.token.lock().unwrap().is_none(), "{network:?}");
        assert!(matches!(*state.auth.lock().unwrap(), AuthMode::Unauthenticated));
        assert!(status["error"].as_str().unwrap().contains("mainnet node"), "{network:?}: {:?}", status["error"]);
        assert_no_wallet_dispatch(&state, &control).await;
    }
}

#[tokio::test]
async fn mainnet_profile_new_credential_does_not_inherit_an_earlier_network_check() {
    let control = Arc::new(ReportControl::default());
    let (state, dir, _server) = mainnet_fixture(Some("bitcoin"), control.clone());
    finish_auth(&state, dir.path()).await;
    assert!(state.status_snapshot().ready);
    authenticate(&state, dir.path()).await.unwrap();
    assert!(state.token.lock().unwrap().is_some());
    assert_no_wallet_dispatch(&state, &control).await;
}

#[tokio::test]
async fn mainnet_profile_refuses_a_node_that_switches_to_signet() {
    let control = Arc::new(ReportControl::default());
    let (state, dir, _server) = mainnet_fixture(Some("bitcoin"), control.clone());
    finish_auth(&state, dir.path()).await;
    assert!(state.status_snapshot().ready);
    *control.reply.lock().unwrap() = Some(ReportReply::network(Some("signet")));
    finish_auth(&state, dir.path()).await;
    let status = serde_json::to_value(state.status_snapshot()).unwrap();
    assert_eq!(status["ready"], false);
    assert_eq!(status["network_refusal"], "not_mainnet");
    assert_no_wallet_dispatch(&state, &control).await;
}

#[test]
fn mainnet_profile_never_runs_a_node_on_this_computer() {
    let state = mainnet_state();
    assert!(state.require_local_node().is_err());
    assert!(state.require_local_setup().is_err());
    assert!(state.remote_mode.load(Ordering::SeqCst));
    assert!(!state.local_startup.load(Ordering::SeqCst));
    // The identifier without the feature is remote only too, and signet only.
    let without_feature = NodeState::for_profile(crate::profile::Profile::for_build(MAINNET_BETA, false, false));
    assert!(without_feature.network_restricted && !without_feature.mainnet_only && without_feature.require_local_node().is_err());
}

#[tokio::test]
async fn mainnet_identifier_without_the_feature_refuses_mainnet() {
    let state = paired_locally(NodeState::for_profile(crate::profile::Profile::for_build(MAINNET_BETA, false, false)));
    let control = Arc::new(ReportControl::default());
    let (state, dir, _server) = auth_fixture_controlled_for_state(state, Some("bitcoin".into()), mock_node::pairing::PairRoutes::Live, None, control.clone());
    finish_auth(&state, dir.path()).await;
    let status = serde_json::to_value(state.status_snapshot()).unwrap();
    assert_eq!(status["ready"], false);
    assert_eq!(status["network_refusal"], "mainnet");
    assert_eq!(status["mainnet_beta"], false);
    assert_no_wallet_dispatch(&state, &control).await;
}

#[tokio::test]
async fn the_feature_with_another_identifier_refuses_mainnet() {
    for identifier in ["tech.mindlink.bitsov", BETA, "tech.mindlink.bitsov.remotetest"] {
        let state = NodeState::for_profile(crate::profile::Profile::for_build(identifier, false, true));
        assert!(state.network_restricted && !state.mainnet_only, "{identifier}");
        let control = Arc::new(ReportControl::default());
        let (state, dir, _server) = auth_fixture_controlled_for_state(paired_locally(state), Some("bitcoin".into()), mock_node::pairing::PairRoutes::Live, None, control.clone());
        finish_auth(&state, dir.path()).await;
        let status = serde_json::to_value(state.status_snapshot()).unwrap();
        assert_eq!(status["ready"], false, "{identifier}");
        assert_eq!(status["network_refusal"], "mainnet", "{identifier}");
        assert_eq!(status["mainnet_beta"], false, "{identifier}");
        assert_no_wallet_dispatch(&state, &control).await;
    }
}

#[test]
fn only_the_mainnet_profile_reports_mainnet_beta() {
    assert!(mainnet_state().status_snapshot().mainnet_beta);
    for (identifier, feature) in [(MAINNET_BETA, false), ("tech.mindlink.bitsov", false), ("tech.mindlink.bitsov", true), (BETA, true), (BETA, false)] {
        let state = NodeState::for_profile(crate::profile::Profile::for_build(identifier, false, feature));
        assert!(!state.status_snapshot().mainnet_beta, "{identifier} {feature}");
    }
    assert!(!NodeState::for_profile(crate::profile::AppProfile::for_platform(MAINNET_BETA, true)).status_snapshot().mainnet_beta);
}

/// In a `mainnet-beta` build the product desktop profile refuses mainnet config
/// before a child starts: the feature never opens another profile.
#[cfg(feature = "mainnet-beta")]
#[test]
fn mainnet_beta_build_refuses_mainnet_config_in_other_desktop_profiles() {
    for identifier in OPEN_DESKTOP_IDENTIFIERS.into_iter().chain([BETA]) {
        assert!(NodeState::for_profile(crate::profile::AppProfile::for_platform(identifier, false)).network_restricted, "{identifier}");
        assert_refused_for(identifier, "[lightning]\nbackend = 'ldk'\nnetwork = 'bitcoin'\n", "mainnet");
        assert_spawns(identifier, "signet");
    }
}
