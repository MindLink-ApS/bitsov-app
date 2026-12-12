//! The whole read path over stdio, as an AI app runs it: the real
//! `bitsov-mcp` binary is spawned with piped stdin and stdout, talks to a
//! live endpoint (the macOS runner on an owner-only socket), and the host
//! reads a mock node through the closed broker with the app's read token.
//!
//! - Not paired: every read tool is refused `not_paired`, the node is never
//!   asked and the app never sees a frame.
//! - Paired: `initialize`, `tools/list` and every read tool round-trip,
//!   wrapped as untrusted data with `{"v": 1, "as_of", "stale"}`. No token,
//!   balance, node id or message text reaches stdout or stderr, and every
//!   call is one audit row.
//! - A send, a pay or a call does not exist: the binary has no such tool.
//!
//! The binary is built once, into its own target directory, so the build
//! never waits on the lock of the test run's own target directory.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use mock_node::{balance_msat, MockNode, CANARIES, SENDER_A};
use serde_json::{json, Value};

use super::broker::BrokerReads;
use super::endpoint::{unix::SOCKET_NAME, Host, ReadSource};
use super::handles::{HandleKey, Handles};
use super::runner::{Runner, IDLE_TIMEOUT};
use super::server::Reads;
use super::session::Outcome;
use super::store::testing::{MemFile, TagSealer};
use super::store::R2Preset;
use crate::ai::{read_topic, Preset, Topic};
use crate::jarvis::assistant_source::NodeAuth;
use crate::jarvis::broker::test_server::TestServer;
use crate::jarvis::broker::{AuditSink, BearerToken};

const TOKEN: &str = "mcp-stdio-test-read-token";
const TOPICS: [Topic; 4] = [Topic::Node, Topic::Channels, Topic::Prices, Topic::Inbox];

struct Quiet;
impl AuditSink for Quiet {
    fn record(&self, _line: &str) {}
}

/// The host's reads: the assistant's broker against the mock node, with the
/// app's own read token. The client never sees the token.
struct MockNodeReads {
    base: String,
}

impl MockNodeReads {
    fn broker(&self, preset: R2Preset, handles: Option<Handles>) -> Box<dyn Reads + '_> {
        let base = self.base.clone();
        Box::new(
            BrokerReads::with_preset(
                move |topic, since| {
                    let auth = NodeAuth::Paired { token: BearerToken::new(TOKEN.into()).unwrap(), scopes: vec!["read".into()] };
                    read_topic(auth, &base, Arc::new(Quiet), topic, since)
                },
                preset,
            )
            .with_handles(handles),
        )
    }
}

impl ReadSource for MockNodeReads {
    fn reads_for(&self, preset: R2Preset) -> Box<dyn Reads + '_> {
        self.broker(preset, None)
    }
    fn reads_for_client(&self, preset: R2Preset, handles: Option<Handles>) -> Box<dyn Reads + '_> {
        self.broker(preset, handles)
    }
}

/// Build `bitsov-mcp` once, into its own target directory.
fn shim_binary() -> &'static Path {
    static BIN: OnceLock<PathBuf> = OnceLock::new();
    BIN.get_or_init(|| {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        let own_target = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.ancestors().nth(3).map(Path::to_path_buf))
            .unwrap_or_else(|| manifest.join("target"))
            .join("mcp-stdio-shim");
        let cargo = std::env::var_os("CARGO").unwrap_or_else(|| "cargo".into());
        let status = Command::new(cargo)
            .current_dir(manifest)
            .args(["build", "--locked", "--quiet", "-p", "bitsov-mcp", "--bin", "bitsov-mcp", "--target-dir"])
            .arg(&own_target)
            .status()
            .expect("run cargo build for bitsov-mcp");
        assert!(status.success(), "bitsov-mcp did not build");
        let bin = own_target.join("debug").join("bitsov-mcp");
        assert!(bin.is_file(), "no binary at {}", bin.display());
        bin
    })
}

/// A short private directory: a socket path must stay under 104 bytes.
fn scratch(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("bss-{}-{tag}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// The spawned shim: its stdin, a reader on its stdout, and the process.
struct Shim {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
}

impl Shim {
    /// Start `bitsov-mcp` as an AI app would: no arguments but the endpoint,
    /// and a home directory of its own for the key file.
    fn spawn(endpoint: &Path, home: &Path) -> Shim {
        let mut child = Command::new(shim_binary())
            .arg("--endpoint")
            .arg(endpoint)
            .env("HOME", home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn bitsov-mcp");
        let stdin = child.stdin.take();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        Shim { child, stdin, stdout }
    }

    fn send(&mut self, frame: Value) {
        let stdin = self.stdin.as_mut().unwrap();
        stdin.write_all(format!("{frame}\n").as_bytes()).unwrap();
        stdin.flush().unwrap();
    }

    /// One request, one reply (with a deadline, so a hang fails the test).
    fn ask(&mut self, frame: Value) -> Value {
        self.send(frame);
        let (sender, receiver) = std::sync::mpsc::channel();
        let mut line = String::new();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let read = self.stdout.read_line(&mut line);
                let _ = sender.send(read.map(|_| ()));
            });
            receiver.recv_timeout(Duration::from_secs(20)).expect("a reply in time").expect("read stdout");
        });
        serde_json::from_str(line.trim_end()).unwrap_or_else(|_| panic!("stdout carries only MCP frames: {line:?}"))
    }

    fn call(&mut self, id: u64, tool: &str) -> Value {
        self.ask(json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":tool,"arguments":{}}}))
    }

    /// End the client's input and collect what the shim wrote to stderr.
    fn finish(mut self) -> String {
        drop(self.stdin.take());
        let mut rest = String::new();
        let _ = std::io::Read::read_to_string(&mut self.stdout, &mut rest);
        let output = self.child.wait_with_output().expect("the shim ends");
        assert!(rest.trim().is_empty(), "nothing after the last reply: {rest:?}");
        String::from_utf8_lossy(&output.stderr).into_owned()
    }
}

fn text(reply: &Value) -> &str {
    reply["result"]["content"][0]["text"].as_str().unwrap_or_else(|| panic!("a text result: {reply}"))
}

/// Pair one client for `topics` through the runner, as the owner approves it
/// in the app, and save its key where the shim looks under `home`.
fn pair_and_save(runner: &Runner, dir: &Path, home: &Path, topics: &[Topic]) -> String {
    runner.host().lock().unwrap().open_pairing(super::runner::now_ms());
    let stream = bitsov_mcp::macos::connect(&dir.join(SOCKET_NAME)).unwrap();
    stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    let (mut reader, mut writer) = (BufReader::new(stream.try_clone().unwrap()), stream);
    let host = runner.host().clone();
    let outcome = bitsov_mcp::pair(&mut reader, &mut writer, "Desk assistant", &[9u8; 32], |_| {}, || {
        let mut host = host.lock().unwrap();
        let now = super::runner::now_ms();
        if let Some(shown) = host.waiting_requests(now).first().cloned() {
            host.commit_approve(&MemFile::default(), Some(&TagSealer), &shown.id, topics, Preset::Counts, now).unwrap();
        }
        true
    })
    .unwrap();
    let bitsov_mcp::PairOutcome::Approved(key) = outcome else { panic!("approved") };
    let id = key.id.clone();
    bitsov_mcp::key_file::save(&home.join("Library/Application Support/bitsov-mcp"), &key).unwrap();
    id
}

fn start(dir: &Path, node: &TestServer) -> Runner {
    let mut host = Host::default();
    host.set_handle_key(Some(HandleKey::from_bytes([4; 32])));
    Runner::start_with_idle(&dir.join("mcp"), Arc::new(Mutex::new(host)), Arc::new(MockNodeReads { base: node.api_base() }), IDLE_TIMEOUT)
        .unwrap()
}

/// Nothing secret or private appears in `text`.
fn assert_nothing_leaks(text: &str, secret_hex: Option<&str>) {
    assert!(!text.contains(TOKEN), "the read token leaked");
    assert!(!text.contains(&balance_msat().to_string()) && !text.contains(&(balance_msat() / 1000).to_string()), "the balance leaked");
    assert!(!text.to_ascii_lowercase().contains(&SENDER_A.to_ascii_lowercase()), "a node id leaked");
    for canary in CANARIES {
        assert!(!text.contains(canary), "{canary} leaked");
    }
    assert!(!text.contains("GET /api"), "route lines leaked");
    if let Some(secret) = secret_hex {
        assert!(!text.contains(secret), "the client's secret leaked");
    }
}

#[test]
fn not_paired_every_read_tool_is_refused_and_nothing_reaches_the_app_or_the_node() {
    let dir = scratch("np");
    let home = dir.join("home");
    std::fs::create_dir_all(&home).unwrap();
    let node = TestServer::start(MockNode::canonical(), TOKEN);
    let mut runner = start(&dir, &node);

    let mut shim = Shim::spawn(&dir.join("mcp").join(SOCKET_NAME), &home);
    let init = shim.ask(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","clientInfo":{"name":"Test app"}}}));
    assert!(init["result"]["capabilities"]["tools"].is_object(), "{init}");
    shim.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
    let list = shim.ask(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}));
    let names: Vec<&str> = list["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, [bitsov_mcp_wire::PAIR_TOOL], "only the pairing tool before pairing");
    for (n, tool) in bitsov_mcp_wire::READ_TOOLS.iter().enumerate() {
        let reply = shim.call(10 + n as u64, tool);
        assert_eq!(reply["result"]["isError"], true, "{tool}");
        let body: Value = serde_json::from_str(text(&reply)).unwrap();
        assert_eq!(body["error"], "not_paired", "{tool}");
    }
    let stderr = shim.finish();
    assert_nothing_leaks(&stderr, None);

    assert!(node.seen().is_empty(), "the node was never asked");
    assert!(runner.host().lock().unwrap().audit_rows().is_empty(), "the app never saw a frame");
    runner.stop();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn paired_the_read_tools_round_trip_over_stdio_with_the_envelope_and_one_audit_row_each() {
    let dir = scratch("rt");
    let home = dir.join("home");
    std::fs::create_dir_all(&home).unwrap();
    let node = TestServer::start(MockNode::canonical(), TOKEN);
    let mut runner = start(&dir, &node);
    let client = pair_and_save(&runner, &dir.join("mcp"), &home, &TOPICS);
    let rows_after_pairing = runner.host().lock().unwrap().audit_rows().len();
    let key_body = std::fs::read_to_string(
        home.join("Library/Application Support/bitsov-mcp").join(bitsov_mcp::key_file::FILE_NAME),
    )
    .unwrap();
    let secret = serde_json::from_str::<Value>(&key_body).unwrap()["secret"].as_str().unwrap().to_owned();

    let mut shim = Shim::spawn(&dir.join("mcp").join(SOCKET_NAME), &home);
    let init = shim.ask(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","clientInfo":{"name":"Test app"}}}));
    assert_eq!(init["result"]["protocolVersion"], super::server::PROTOCOL_VERSION, "{init}");
    shim.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
    let list = shim.ask(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}));
    let names: Vec<&str> = list["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, bitsov_mcp_wire::READ_TOOLS, "the approved read tools, and nothing that sends");

    let mut out = String::new();
    let mut called = Vec::new();
    for (n, tool) in bitsov_mcp_wire::READ_TOOLS.iter().enumerate() {
        let reply = shim.call(10 + n as u64, tool);
        called.push((*tool).to_owned());
        assert_eq!(reply["result"]["isError"], false, "{tool}: {reply}");
        let wrapped: Value = serde_json::from_str(text(&reply)).unwrap();
        assert_eq!(wrapped["v"], 1, "{tool}");
        assert_eq!(wrapped["trust"], "untrusted_data", "{tool}");
        assert!(wrapped["stale"].is_boolean(), "{tool}");
        assert!(wrapped["as_of"].is_u64() || wrapped["as_of"].is_null(), "{tool}");
        assert_eq!(wrapped["data"]["shared"], "counts", "{tool}");
        out.push_str(&reply.to_string());
    }
    // The status says plainly that sending is not available.
    let status: Value = serde_json::from_str(text(&shim.call(20, "bitsov_status"))).unwrap();
    called.push("bitsov_status".into());
    assert_eq!(status["sending"]["available"], false);
    // The contacts are masked handles.
    let contacts: Value = serde_json::from_str(text(&shim.call(21, "bitsov_contacts"))).unwrap();
    called.push("bitsov_contacts".into());
    let book = contacts["data"]["data"][0]["contacts"].as_array().expect("a phone book");
    assert!(!book.is_empty() && book.iter().all(|c| c["handle"].as_str().is_some_and(|h| h.starts_with("contact-"))), "{contacts}");

    // Spending tools do not exist, whatever the model asks.
    for (n, tool) in ["bitsov_send_message", "bitsov_place_call", "bitsov_balance", "bitsov_recent_payments", "bitsov_allowance", "pay"].iter().enumerate() {
        let reply = shim.call(30 + n as u64, tool);
        assert_eq!(reply["error"]["message"], "unknown tool", "{tool}: {reply}");
        called.push((*tool).to_owned());
    }
    let stderr = shim.finish();
    assert_nothing_leaks(&out, Some(&secret));
    assert_nothing_leaks(&stderr, Some(&secret));

    // Every call is one audit row for this client, in order.
    let host = runner.host().lock().unwrap();
    let rows: Vec<_> = host.audit_rows()[rows_after_pairing..].iter().filter(|row| row.client == client).collect();
    let tools: Vec<&str> = rows.iter().map(|row| row.tool.as_str()).filter(|tool| !tool.is_empty()).collect();
    for tool in &called {
        assert!(tools.contains(&tool.as_str()), "no audit row for {tool}: {tools:?}");
    }
    let reads = rows.iter().filter(|row| row.outcome == Outcome::Read).count();
    assert_eq!(reads, bitsov_mcp_wire::READ_TOOLS.len() + 2, "one row per read");
    let refused = rows.iter().filter(|row| row.outcome == Outcome::Refused && called[called.len() - 6..].contains(&row.tool)).count();
    assert_eq!(refused, 6, "one row per refused call");
    drop(host);
    // The node was read only on the read routes, never a write.
    let seen = node.seen();
    assert!(!seen.is_empty() && seen.iter().all(|seen| seen.method == "GET"), "reads only");
    runner.stop();
    let _ = std::fs::remove_dir_all(&dir);
}
