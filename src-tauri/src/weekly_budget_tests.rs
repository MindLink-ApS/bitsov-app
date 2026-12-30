use super::*;
use serde_json::json;
use std::sync::{Arc, Mutex};

pub(crate) const OP: &str = "12345678-1234-1234-1234-123456789abc";

/// A node `weekly_budget` view whose message is the node's bytes for its fields.
pub(crate) fn view(self_approval: bool) -> Value {
    let mut v = json!({
        "op_id": OP, "node": "fp", "client_id": "requester", "client_pubkey": "ABCDEF000000123456",
        "epoch": 2, "grant_op": null,
        "request": {"kind": "weekly_budget", "terms": {"weekly_msat": 17_500_000, "daily_msat": 2_500_000, "per_call_max_msat": 1_000_000, "days": 7}},
        "nonce": "ab".repeat(16), "expires_at": 1_790_000_300,
        "approval_message": "", "status": "pending",
        "owner_action": "Approve these exact terms on a different enrolled owner device",
    });
    if self_approval {
        v["self_approval"] = json!(true);
    }
    v["approval_message"] = json!(expected(&v));
    v
}

fn expected(v: &Value) -> String {
    let mut v = v.clone();
    v["approval_message"] = json!("");
    serde_json::from_value::<View>(v).unwrap().expected_message()
}

#[test]
fn the_message_is_the_node_format_byte_for_byte() {
    assert_eq!(
        view(false)["approval_message"],
        "bitsov-owner-approval-v1\nnode:fp\nkind:weekly_budget\nclient:requester\nclient_pubkey:ABCDEF000000123456\nepoch:2\ngrant_op:-\nrecipient:-\nmax_total_msat:17500000\nbudget_msat:17500000\nper_call_max_msat:1000000\nwindow_secs:604800\nop_id:12345678-1234-1234-1234-123456789abc\nnonce:abababababababababababababababab\nexpires_at:1790000300\ndaily_msat:2500000"
    );
    assert_eq!(
        view(true)["approval_message"].as_str().unwrap(),
        format!("{}\nself_approval:true", view(false)["approval_message"].as_str().unwrap())
    );
    let mut v = view(false);
    v["grant_op"] = json!("op-live");
    assert!(expected(&v).contains("\ngrant_op:op-live\n"));
}

#[test]
fn the_terms_and_prompt_come_only_from_the_node_fields() {
    let v = checked_view(&view(true)).unwrap();
    assert_eq!(
        lines(v.terms()),
        [
            "Let this app spend from a weekly budget",
            "Each day: up to 2\u{202f}500 sats",
            "In all: up to 17\u{202f}500 sats",
            "Each payment: up to 1\u{202f}000 sats",
            "Messages: up to 6 sats each",
            "For: 7 days",
        ]
    );
    assert_eq!(
        self_prompt(&v),
        "Let this app spend from a weekly budget · Each day: up to 2\u{202f}500 sats · In all: up to 17\u{202f}500 sats · Each payment: up to 1\u{202f}000 sats · Messages: up to 6 sats each · For: 7 days · On this Mac, the box’s only owner device"
    );
    let mut one = view(false);
    one["request"]["terms"]["days"] = json!(1);
    one["approval_message"] = json!(expected(&one));
    assert_eq!(lines(checked_view(&one).unwrap().terms())[5], "For: 1 day");
}

#[test]
fn any_view_that_is_not_exactly_its_fields_is_refused() {
    let base = view(false);
    let mut cases: Vec<Value> = Vec::new();
    let edits: Vec<fn(&mut Value)> = vec![
        |v: &mut Value| v["approval_message"] = json!(format!("{}\n", v["approval_message"].as_str().unwrap())),
        |v: &mut Value| v["approval_message"] = json!(v["approval_message"].as_str().unwrap().replace('\n', "\r\n")),
        // A changed number without its bytes.
        |v: &mut Value| v["request"]["terms"]["weekly_msat"] = json!(10_000_001),
        |v: &mut Value| v["request"]["terms"]["daily_msat"] = json!(2_400_000),
        |v: &mut Value| v["request"]["terms"]["per_call_max_msat"] = json!(600_000),
        |v: &mut Value| v["request"]["terms"]["days"] = json!(6),
        // Marked for self approval without the signed line, and the reverse.
        |v: &mut Value| v["self_approval"] = json!(true),
        // Terms the node did not normalize, or did not send.
        |v: &mut Value| { v["request"]["terms"].as_object_mut().unwrap().remove("daily_msat"); },
        |v: &mut Value| { v["request"]["terms"].as_object_mut().unwrap().remove("days"); },
        |v: &mut Value| v["request"]["terms"]["extra"] = json!(1),
        |v: &mut Value| v["prompt"] = json!("approve anything"),
        |v: &mut Value| v["request"]["kind"] = json!("spend_grant"),
        |v: &mut Value| v["approval_message"] = json!(v["approval_message"].as_str().unwrap().replace("bitsov-owner-approval-v1", "bitsov-owner-present-grant-v1")),
    ];
    for edit in edits {
        let mut v = base.clone();
        edit(&mut v);
        cases.push(v);
    }
    let mut zero = base.clone();
    zero["request"]["terms"]["days"] = json!(0);
    zero["approval_message"] = json!(expected(&zero));
    cases.push(zero);
    let mut unsigned_self = view(true);
    unsigned_self["approval_message"] = base["approval_message"].clone();
    cases.push(unsigned_self);
    for (i, v) in cases.iter().enumerate() {
        assert_eq!(checked_view(v).unwrap_err().code, "approval_changed", "case {i}");
    }
    assert!(checked_view(&base).is_ok());
}

#[test]
fn self_approval_checks_precede_any_prompt() {
    let v = view(true);
    let shown = v["approval_message"].as_str().unwrap();
    assert!(checked_self(&v, "requester", shown, &ASKED).is_ok());
    // Another pairing's request, an ordinary request, a different text shown,
    // a request no longer pending.
    assert_eq!(checked_self(&v, "other", shown, &ASKED).unwrap_err().code, "approval_changed");
    let ordinary = view(false);
    assert_eq!(checked_self(&ordinary, "requester", ordinary["approval_message"].as_str().unwrap(), &ASKED).unwrap_err().code, "approval_changed");
    assert_eq!(checked_self(&v, "requester", &format!("{shown}\n"), &ASKED).unwrap_err().code, "approval_changed");
    let mut used = v.clone();
    used["status"] = json!("consumed");
    assert_eq!(checked_self(&used, "requester", shown, &ASKED).unwrap_err().code, "approval_changed");
}

#[test]
fn a_self_approval_signs_only_the_terms_this_app_asked_for() {
    // The renderer and the host state the same numbers.
    let ts = include_str!("../../src/control/ownerApproval.ts");
    assert!(ts.contains(
        "WEEKLY_BUDGET_TERMS_STANDARD = { weekly_msat: 17_500_000, daily_msat: 2_500_000, per_call_max_msat: 1_000_000, days: 7 }"
    ));
    assert!(ts.contains(
        "WEEKLY_BUDGET_TERMS_BETA = { weekly_msat: 17_500_000, daily_msat: 2_500_000, per_call_max_msat: 2_500_000, days: 7 }"
    ));
    // The test build has VITE_BETA_SPEND_LIMITS off: the card asks what it always asked.
    assert_eq!(ASKED, STANDARD);
    let v = view(true);
    assert_eq!(*checked_view(&v).unwrap().terms(), ASKED);
    // A node view whose bytes match its own fields, but whose numbers are not
    // the ones the card showed, is refused before any prompt.
    for (field, value) in [
        ("weekly_msat", json!(35_000_000)),
        ("daily_msat", json!(1_000_000)),
        ("per_call_max_msat", json!(2_000_000)),
        ("days", json!(3)),
    ] {
        let mut other = v.clone();
        other["request"]["terms"][field] = json!(value);
        other["approval_message"] = json!(expected(&other));
        assert!(checked_view(&other).is_ok(), "{field}: a well-formed view");
        let shown = other["approval_message"].as_str().unwrap();
        assert_eq!(checked_self(&other, "requester", shown, &ASKED).unwrap_err().code, "approval_changed", "{field}");
    }
}

#[tokio::test]
async fn other_terms_never_reach_the_prompt() {
    let mut other = view(true);
    other["request"]["terms"]["per_call_max_msat"] = json!(2_000_000);
    other["approval_message"] = json!(expected(&other));
    let shown = other["approval_message"].as_str().unwrap().to_owned();
    let read = line("GET", &format!("/pair/approval/{OP}"));
    let e = refused_before_prompt(
        vec![(line("GET", "/pair/device-keys"), 200, keys(1, &[KEY], None)), terms_line(), (read, 200, other)],
        &shown,
    )
    .await;
    assert_eq!(e.code, "approval_changed");
}

#[test]
fn another_owner_device_approves_an_ordinary_request_but_never_a_self_approval() {
    let v = view(false);
    let shown = v["approval_message"].as_str().unwrap();
    assert_eq!(
        owner_approval::checked_approval(&v, "owner", shown).unwrap(),
        "Let this app spend from a weekly budget · Each day: up to 2\u{202f}500 sats · In all: up to 17\u{202f}500 sats · Each payment: up to 1\u{202f}000 sats · Messages: up to 6 sats each · For: 7 days · Requested by app abcdef…123456"
    );
    let s = view(true);
    assert_eq!(
        owner_approval::checked_approval(&s, "owner", s["approval_message"].as_str().unwrap()).unwrap_err().code,
        "approval_changed"
    );
    let mut forged = v.clone();
    forged["request"]["terms"]["weekly_msat"] = json!(99_000_000);
    assert_eq!(owner_approval::checked_approval(&forged, "owner", shown).unwrap_err().code, "approval_changed");
}

// ---- self approval against a node on loopback -------------------------------

type Replies = Arc<Mutex<Vec<(String, u16, Value)>>>;

/// Answers each request with the next scripted reply, checking its line, and
/// records every request body.
pub(crate) async fn scripted(replies: Vec<(String, u16, Value)>) -> (Arc<NodeState>, Arc<Mutex<Vec<(String, String)>>>, tokio::task::JoinHandle<()>) {
    scripted_hook(replies, None).await
}

/// What the owner does while the host waits on one read.
type Hook = (usize, Box<dyn FnOnce(&NodeState) + Send>);

/// `scripted`, running `hook` on the state right before the reply to request
/// number `hook.0` (counted from 0) is sent.
pub(crate) async fn scripted_hook(replies: Vec<(String, u16, Value)>, hook: Option<Hook>) -> (Arc<NodeState>, Arc<Mutex<Vec<(String, String)>>>, tokio::task::JoinHandle<()>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    assert!(port != 3141 && port != 3242);
    let state = Arc::new(NodeState::for_api(format!("http://127.0.0.1:{port}/api/v1")));
    *state.token.lock().unwrap() = Some("test-pairing-token".into());
    *state.auth.lock().unwrap() = AuthMode::Paired(pairing::PairedSession {
        client_id: "requester".into(),
        scopes: vec!["read".into(), "receive".into()],
        token: "test-pairing-token".into(),
        expires_at: now_unix() + 600,
    });
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    let replies: Replies = Arc::new(Mutex::new(replies));
    let on = state.clone();
    let mut hook = hook;
    let mut served = 0usize;
    let server = tokio::spawn(async move {
        loop {
            if replies.lock().unwrap().is_empty() {
                return;
            }
            // A request the host never makes fails the test by name, never hangs it.
            let next = replies.lock().unwrap()[0].0.clone();
            let (mut socket, _) = tokio::time::timeout(std::time::Duration::from_secs(30), listener.accept())
                .await
                .unwrap_or_else(|_| panic!("the host never asked: {next}"))
                .unwrap();
            let mut bytes = Vec::new();
            let mut chunk = [0u8; 8192];
            let (line, body) = loop {
                let n = socket.read(&mut chunk).await.unwrap();
                assert!(n > 0);
                bytes.extend_from_slice(&chunk[..n]);
                if let Some(end) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = std::str::from_utf8(&bytes[..end]).unwrap().to_owned();
                    let length: usize = head
                        .lines()
                        .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length: ").map(str::to_owned))
                        .map(|n| n.parse().unwrap())
                        .unwrap_or(0);
                    if bytes.len() < end + 4 + length {
                        continue;
                    }
                    break (head.lines().next().unwrap().to_owned(), String::from_utf8_lossy(&bytes[end + 4..end + 4 + length]).to_string());
                }
            };
            let (want, status, reply) = replies.lock().unwrap().remove(0);
            assert_eq!(line, want);
            log.lock().unwrap().push((line, body));
            if hook.as_ref().is_some_and(|(at, _)| *at == served) {
                (hook.take().unwrap().1)(&on);
            }
            served += 1;
            let reply = reply.to_string();
            socket
                .write_all(format!("HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}", reply.len()).as_bytes())
                .await
                .unwrap();
        }
    });
    (state, seen, server)
}

const KEY: &str = "abababababababababababababababab";

pub(crate) fn keys(count: u64, ids: &[&str], cooldown: Option<i64>) -> Value {
    json!({"device_approvals": "enabled", "owner_device_count": count, "owner_device_root": true,
        "owner_key_cooldown_until": cooldown,
        "device_keys": ids.iter().map(|k| json!({"key_id": k, "fingerprint": "AB", "name": null, "registered_at": 1})).collect::<Vec<_>>()})
}

pub(crate) fn line(method: &str, path: &str) -> String {
    format!("{method} /api/v1{path} HTTP/1.1")
}

pub(crate) fn status_with(caps: &[&str]) -> (String, u16, Value) {
    (line("GET", "/status"), 200, json!({"api_capabilities": caps}))
}

fn status_line() -> (String, u16, Value) {
    status_with(&["owner_device_approval_v1", CAPABILITY, SELF_CAPABILITY])
}

/// The box's terms, read for the press (a box that reports no spend bounds).
fn terms_line() -> (String, u16, Value) {
    (line("GET", "/pair/grant"), 200, json!({"grant": null}))
}

#[tokio::test]
async fn one_touch_id_signs_the_node_bytes_and_posts_them_for_this_device() {
    let v = view(true);
    let shown = v["approval_message"].as_str().unwrap().to_owned();
    let mut consumed = v.clone();
    consumed["status"] = json!("consumed");
    let (state, seen, server) = scripted(vec![
        status_line(),
        (line("GET", "/pair/device-keys"), 200, keys(1, &[KEY], None)),
        terms_line(),
        (line("GET", &format!("/pair/approval/{OP}")), 200, v.clone()),
        (line("GET", &format!("/pair/approval/{OP}")), 200, v.clone()),
        (line("POST", &format!("/pair/approval/{OP}/approve")), 200, consumed.clone()),
    ])
    .await;
    let signed = Arc::new(Mutex::new(None));
    let record = signed.clone();
    let out = self_approve_with(&state, "requester", KEY, OP, &shown, |message, reason| {
        *record.lock().unwrap() = Some((message, reason));
        std::future::ready(Ok("3045".to_string()))
    })
    .await
    .unwrap();
    server.await.unwrap();
    assert_eq!(out, consumed);
    let (message, reason) = signed.lock().unwrap().clone().unwrap();
    assert_eq!(message.as_bytes(), shown.as_bytes());
    assert!(message.ends_with("\ndaily_msat:2500000\nself_approval:true"));
    assert_eq!(reason, self_prompt(&checked_view(&v).unwrap()));
    let posted: Value = serde_json::from_str(&seen.lock().unwrap()[5].1).unwrap();
    assert_eq!(posted, json!({"approver_key_id": KEY, "signature": "3045"}));
}

async fn refused_before_prompt(replies: Vec<(String, u16, Value)>, shown: &str) -> ActionError {
    let replies = std::iter::once(status_line()).chain(replies).collect();
    let (state, _seen, server) = scripted(replies).await;
    let err = self_approve_with(&state, "requester", KEY, OP, shown, |_, _| {
        panic!("a refused self approval reached the biometric signer");
        #[allow(unreachable_code)]
        std::future::ready(Ok(String::new()))
    })
    .await
    .unwrap_err();
    server.await.unwrap();
    err
}

#[tokio::test]
async fn second_devices_pauses_and_changes_never_reach_the_prompt() {
    let v = view(true);
    let shown = v["approval_message"].as_str().unwrap().to_owned();
    let read = line("GET", &format!("/pair/approval/{OP}"));
    let keys_line = line("GET", "/pair/device-keys");
    // Two owner devices: the other one approves.
    let e = refused_before_prompt(vec![(keys_line.clone(), 200, keys(2, &[KEY, "cd"], None))], &shown).await;
    assert_eq!(e.code, "approval_forbidden");
    // Another device is the only one.
    let e = refused_before_prompt(vec![(keys_line.clone(), 200, keys(1, &["cd"], None))], &shown).await;
    assert_eq!(e.code, "approval_forbidden");
    // A key-change pause is running.
    let later = now_unix() as i64 + 3600;
    let e = refused_before_prompt(vec![(keys_line.clone(), 200, keys(1, &[KEY], Some(later)))], &shown).await;
    assert_eq!((e.code, e.reason.as_deref()), ("approval_key_cooldown", Some("approval_key_cooldown")));
    // Device approvals are off.
    let mut off = keys(1, &[KEY], None);
    off["device_approvals"] = json!("seed_password_not_typed");
    let e = refused_before_prompt(vec![(keys_line.clone(), 200, off)], &shown).await;
    assert_ne!(e.code, "approval_changed");
    // The request changed between the read and the re-read before the prompt.
    let mut moved = v.clone();
    moved["request"]["terms"]["weekly_msat"] = json!(10_000_000);
    moved["approval_message"] = json!(expected(&moved));
    let e = refused_before_prompt(
        vec![(keys_line.clone(), 200, keys(1, &[KEY], None)), terms_line(), (read.clone(), 200, v.clone()), (read.clone(), 200, moved)],
        &shown,
    )
    .await;
    assert_eq!(e.code, "approval_changed");
    // The node's request is not the one shown.
    let e = refused_before_prompt(vec![(keys_line.clone(), 200, keys(1, &[KEY], None)), terms_line(), (read.clone(), 200, v.clone())], "other text").await;
    assert_eq!(e.code, "approval_changed");
    // The node says the pause began after the device list was read.
    let e = refused_before_prompt(
        vec![(keys_line, 200, keys(1, &[KEY], None)), terms_line(), (read, 409, json!({"error": "paused", "reason": "approval_key_cooldown"}))],
        &shown,
    )
    .await;
    assert_eq!(e.code, "approval_key_cooldown");
}

#[tokio::test]
async fn a_node_that_does_not_offer_self_approval_is_never_asked() {
    let v = view(true);
    let (state, seen, server) = scripted(vec![status_with(&["owner_device_approval_v1", CAPABILITY])]).await;
    let err = self_approve_with(&state, "requester", KEY, OP, v["approval_message"].as_str().unwrap(), |_, _| {
        panic!("signed without the node's self-approval capability");
        #[allow(unreachable_code)]
        std::future::ready(Ok(String::new()))
    })
    .await
    .unwrap_err();
    server.await.unwrap();
    assert_eq!(err.code, "approval_forbidden");
    assert_eq!(seen.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_pairing_change_during_the_prompt_posts_nothing() {
    let v = view(true);
    let shown = v["approval_message"].as_str().unwrap().to_owned();
    let read = line("GET", &format!("/pair/approval/{OP}"));
    let (state, seen, server) = scripted(vec![
        status_line(),
        (line("GET", "/pair/device-keys"), 200, keys(1, &[KEY], None)),
        terms_line(),
        (read.clone(), 200, v.clone()),
        (read, 200, v.clone()),
    ])
    .await;
    let auth = state;
    let during = auth.clone();
    let err = self_approve_with(&auth, "requester", KEY, OP, &shown, move |_, _| {
        *during.auth.lock().unwrap() = AuthMode::Unauthenticated;
        std::future::ready(Ok("3045".to_string()))
    })
    .await
    .unwrap_err();
    server.await.unwrap();
    assert_eq!(err.code, "approval_changed");
    assert!(seen.lock().unwrap().iter().all(|(l, _)| !l.starts_with("POST")));
}

/// The spend request the weekly card is shown for.
fn waiting(state: &NodeState, op_id: &str) {
    state.spend.lock().unwrap().set_pending(act::Elevation {
        op_id: op_id.into(),
        expires_at_ms: now_ms() + 300_000,
        owner_action: "approve on the box".into(),
        owner_can_grant: true,
    });
}

/// The owner's Cancel, as `do_spend_cancel` leaves the state once the node
/// withdrew the request.
fn cancel(state: &NodeState) {
    state.spend.lock().unwrap().clear_pending();
    *state.wants.lock().unwrap() = Wants::default();
}

/// Every read of a self approval, in order: capabilities, device keys, the
/// requester's read and the re-read right before the prompt.
fn self_reads(v: &Value) -> Vec<(String, u16, Value)> {
    let read = line("GET", &format!("/pair/approval/{OP}"));
    vec![
        status_line(),
        (line("GET", "/pair/device-keys"), 200, keys(1, &[KEY], None)),
        terms_line(),
        (read.clone(), 200, v.clone()),
        (read, 200, v.clone()),
    ]
}

#[tokio::test]
async fn a_cancel_while_the_host_reads_never_reaches_the_prompt() {
    let v = view(true);
    let shown = v["approval_message"].as_str().unwrap().to_owned();
    // Cancel lands while the host reads capabilities, device keys, the box's
    // terms, the request, or re-reads it; or a Lock, or a request asked in its place.
    let owner: Vec<(&str, fn(&NodeState))> = vec![
        ("cancel", cancel),
        ("lock", |s: &NodeState| { s.spend.lock().unwrap().lock(); }),
        ("replaced", |s: &NodeState| waiting(s, "c502")),
    ];
    for (what, act) in owner {
        for at in 0..self_reads(&v).len() {
            let replies = self_reads(&v).into_iter().take(at + 1).collect();
            let (state, seen, server) = scripted_hook(replies, Some((at, Box::new(act)))).await;
            waiting(&state, "c501");
            let err = self_approve_with(&state, "requester", KEY, OP, &shown, |_, _| {
                panic!("{what} at read {at}: the biometric signer was reached");
                #[allow(unreachable_code)]
                std::future::ready(Ok(String::new()))
            })
            .await
            .unwrap_err();
            server.await.unwrap();
            assert_eq!((err.code, err.message.as_str()), ("approval_changed", withdrawn().message.as_str()), "{what} at read {at}");
            assert!(seen.lock().unwrap().iter().all(|(l, _)| !l.starts_with("POST")), "{what} at read {at}");
        }
    }
}

#[tokio::test]
async fn a_cancel_during_the_prompt_posts_nothing() {
    let v = view(true);
    let shown = v["approval_message"].as_str().unwrap().to_owned();
    let (state, seen, server) = scripted(self_reads(&v)).await;
    waiting(&state, "c501");
    let during = state.clone();
    let err = self_approve_with(&state, "requester", KEY, OP, &shown, move |_, _| {
        cancel(&during);
        std::future::ready(Ok("3045".to_string()))
    })
    .await
    .unwrap_err();
    server.await.unwrap();
    assert_eq!((err.code, err.message.as_str()), ("approval_changed", withdrawn().message.as_str()));
    assert!(seen.lock().unwrap().iter().all(|(l, _)| !l.starts_with("POST")));
}

#[tokio::test]
async fn a_request_still_waiting_is_approved_with_one_touch_id() {
    let v = view(true);
    let shown = v["approval_message"].as_str().unwrap().to_owned();
    let mut consumed = v.clone();
    consumed["status"] = json!("consumed");
    let mut replies = self_reads(&v);
    replies.push((line("POST", &format!("/pair/approval/{OP}/approve")), 200, consumed.clone()));
    let (state, _seen, server) = scripted(replies).await;
    waiting(&state, "c501");
    let out = self_approve_with(&state, "requester", KEY, OP, &shown, |_, _| std::future::ready(Ok("3045".to_string())))
        .await
        .unwrap();
    server.await.unwrap();
    assert_eq!(out, consumed);
}

#[tokio::test]
async fn self_approval_needs_this_devices_noise_session() {
    let state = NodeState::for_api("http://127.0.0.1:1/api/v1");
    assert_eq!(self_approve(&state, OP, "m").await.unwrap_err().code, "approval_forbidden");
    let (state, _seen, server) = scripted(vec![]).await;
    assert_eq!(
        self_approve_with(&state, "requester", KEY, "../device-keys", "m", |_, _| std::future::ready(Ok(String::new())))
            .await
            .unwrap_err()
            .code,
        "approval_invalid"
    );
    server.await.unwrap();
}

#[test]
fn the_cooldown_refusal_is_its_own_code() {
    let err = owner_approval::refusal(409, r#"{"error":"paused until 5","reason":"approval_key_cooldown"}"#);
    assert_eq!((err.code, err.reason.as_deref()), ("approval_key_cooldown", Some("approval_key_cooldown")));
    assert_eq!(owner_approval::refusal(409, r#"{"error":"gone"}"#).code, "approval_expired");
}

#[test]
fn no_refusal_text_names_a_command_a_terminal_or_the_seed() {
    for e in [cooldown(), not_single(), changed(), withdrawn()] {
        let m = e.message.to_lowercase();
        for word in ["konsensus", "terminal", "command", "seed", "token", "ssh"] {
            assert!(!m.contains(word), "{m}");
        }
    }
}

// ---- proposals inside a weekly budget ----------------------------------------

fn allowance(remaining: u64, weekly_remaining: Option<u64>, until_in: i64) -> grant::Allowance {
    grant::Allowance {
        daily_msat: 2_500_000,
        per_call_max_msat: 700_000,
        until: 1_000_000 + until_in,
        set_by: "device:k".into(),
        set_at: 1_000_000 - 60,
        remaining_msat: remaining,
        weekly_msat: weekly_remaining.map(|_| 10_000_000),
        weekly_remaining_msat: weekly_remaining,
    }
}

#[test]
fn a_proposal_fits_the_weekly_budget_or_takes_the_owner_path() {
    let now = 1_000_000;
    let p = |amount, minimum, a: &grant::Allowance| grant::proposal_within(amount, minimum, None, a, now);
    // Within today's room and the per-payment limit, for a day.
    assert_eq!(
        p(400_000, None, &allowance(2_500_000, Some(10_000_000), 7 * 86_400)),
        Some(json!({"budget_msat": 400_000, "ttl_secs": 86_400, "per_call_max_msat": 400_000}))
    );
    assert_eq!(
        p(9_000_000, None, &allowance(2_500_000, Some(10_000_000), 7 * 86_400)),
        Some(json!({"budget_msat": 2_500_000, "ttl_secs": 86_400, "per_call_max_msat": 700_000}))
    );
    // The week's room binds while the day has room; the end binds the length.
    assert_eq!(
        p(2_000_000, None, &allowance(2_500_000, Some(300_000), 3_600)),
        Some(json!({"budget_msat": 300_000, "ttl_secs": 3_600, "per_call_max_msat": 300_000}))
    );
    // Nothing left, ended, too short, a console allowance, or a call hold that no longer fits.
    assert_eq!(p(400_000, None, &allowance(0, Some(10_000_000), 86_400)), None);
    assert_eq!(p(400_000, None, &allowance(2_500_000, Some(0), 86_400)), None);
    assert_eq!(p(400_000, None, &allowance(2_500_000, Some(10_000_000), 0)), None);
    assert_eq!(p(400_000, None, &allowance(2_500_000, Some(10_000_000), 30)), None);
    assert_eq!(p(400_000, None, &allowance(2_500_000, None, 86_400)), None);
    assert_eq!(p(100_000, Some(600_000), &allowance(500_000, Some(10_000_000), 86_400)), None);
    assert_eq!(
        p(100_000, Some(400_000), &allowance(500_000, Some(10_000_000), 86_400)),
        Some(json!({"budget_msat": 400_000, "ttl_secs": 86_400, "per_call_max_msat": 400_000}))
    );
}

#[test]
fn a_used_day_or_week_is_said_as_such_never_sent_to_the_owner() {
    use grant::WeeklyShort::{Day, Week};
    let now = 1_000_000;
    let short = |amount, minimum, hold, a: &grant::Allowance| grant::weekly_short(amount, minimum, hold, a, now);
    // The day used, the week not: the day. A call whose minimum the day cannot hold: the day.
    assert_eq!(short(400_000, None, None, &allowance(0, Some(5_000_000), 86_400)), Some(Day));
    assert_eq!(short(100_000, Some(921_000), Some(700_000), &allowance(500_000, Some(5_000_000), 86_400)), Some(Day));
    // The week used: the week, whatever the day.
    assert_eq!(short(400_000, None, None, &allowance(2_500_000, Some(0), 86_400)), Some(Week));
    assert_eq!(short(100_000, Some(900_000), None, &allowance(0, Some(800_000), 86_400)), Some(Week));
    // It fits: nothing to say.
    assert_eq!(short(400_000, None, None, &allowance(2_500_000, Some(5_000_000), 86_400)), None);
    // Not the day's or the week's doing: the owner path, as before.
    assert_eq!(short(100_000, Some(900_000), Some(800_000), &allowance(0, Some(5_000_000), 86_400)), None, "hold above the per-payment limit");
    assert_eq!(short(400_000, None, None, &allowance(0, None, 86_400)), None, "a console allowance");
    assert_eq!(short(400_000, None, None, &allowance(0, Some(5_000_000), 30)), None, "ends too soon");
    assert_eq!(short(400_000, None, None, &allowance(0, Some(5_000_000), 0)), None, "ended");
    assert_eq!(short(100_000, Some(3_000_000), None, &allowance(0, Some(5_000_000), 86_400)), None, "more than a whole day");
    // The words: what the box allows, and no time it does not know.
    let a = allowance(0, Some(0), 86_400);
    let day = grant::weekly_short_error(Day, &a);
    assert_eq!(day.code, "box_day_used");
    assert!(day.message.starts_with("Today’s amount is used: your box pays at most 2"), "{}", day.message);
    assert!(day.message.contains("as the last 24 hours roll on") && day.message.ends_with("Nothing was sent or paid."), "{}", day.message);
    assert_eq!(day.opens_at_ms, None);
    let week = grant::weekly_short_error(Week, &a);
    assert_eq!(week.code, "box_week_used");
    assert!(week.message.contains("in any 7 days") && week.message.ends_with("Nothing was sent or paid."), "{}", week.message);
}

/// A call of an hour, as a box holds it: 60 minutes at 10 + 5 sats and the closing hangup (906), and
/// the offer (15). It fits every bound the weekly budget meets; one signed with 700 stays at 700.
#[test]
fn an_hours_call_fits_a_payment_of_the_weekly_budget_and_every_bound_beside_it() {
    let (hold, all) = (906_000, 921_000);
    let own = grant::SpendBounds::DEFAULT;
    assert!(all <= STANDARD.per_call_max_msat);
    assert!(STANDARD.per_call_max_msat <= own.max_msat_per_10_minutes, "the box's ten minutes");
    assert!(STANDARD.per_call_max_msat <= own.per_payment_max_msat && STANDARD.per_call_max_msat <= STANDARD.daily_msat);
    assert!(STANDARD.per_call_max_msat <= crate::mainnet_limits::PER_PAYMENT_MSAT);
    let now = 1_000_000;
    let of = |per| grant::Allowance { per_call_max_msat: per, ..allowance(2_500_000, Some(10_000_000), 7 * 86_400) };
    let asks = |per| grant::proposal_within(2_500_000, Some(all), Some(hold), &of(per), now);
    assert_eq!(asks(STANDARD.per_call_max_msat), Some(json!({"budget_msat": 2_500_000, "ttl_secs": 86_400, "per_call_max_msat": 1_000_000})));
    assert_eq!(asks(700_000), None, "an earlier approval keeps its own number");
}

#[test]
fn a_call_hold_above_the_per_payment_limit_takes_the_owner_path() {
    let now = 1_000_000;
    let a = allowance(2_500_000, Some(10_000_000), 7 * 86_400);
    // A hold the window's per-payment limit cannot pay is never proposed inside the budget.
    assert_eq!(grant::proposal_within(100_000, Some(900_000), Some(800_000), &a, now), None);
    assert_eq!(grant::proposal_within(1_000_000, Some(1_000_000), Some(700_001), &a, now), None);
    // A hold at the limit, with its signals on top, still fits.
    assert_eq!(
        grant::proposal_within(100_000, Some(900_000), Some(700_000), &a, now),
        Some(json!({"budget_msat": 900_000, "ttl_secs": 86_400, "per_call_max_msat": 700_000}))
    );
    // An explicit budget is many payments: its size alone is no hold.
    assert_eq!(
        grant::proposal_within(1_200_000, Some(1_200_000), None, &a, now),
        Some(json!({"budget_msat": 1_200_000, "ttl_secs": 86_400, "per_call_max_msat": 700_000}))
    );
}

#[test]
fn the_allowance_is_read_strictly_and_its_absence_is_none() {
    assert_eq!(grant::parse_allowance(r#"{"grant":null}"#).unwrap(), None);
    assert_eq!(grant::parse_allowance(r#"{"grant":null,"allowance":null}"#).unwrap(), None);
    let body = json!({"grant": null, "allowance": {"daily_msat": 2_500_000, "per_call_max_msat": 700_000, "until": 5, "set_by": "device:k",
        "set_at": 1, "remaining_msat": 2_500_000, "weekly_msat": 10_000_000, "weekly_remaining_msat": 9_000_000}});
    let a = grant::parse_allowance(&body.to_string()).unwrap().unwrap();
    assert_eq!((a.weekly_msat, a.weekly_remaining_msat, a.until), (Some(10_000_000), Some(9_000_000), 5));
    assert_eq!(grant::parse_allowance(r#"{"allowance":{"daily_msat":"x"}}"#).unwrap_err().code, "grant_unknown");
    assert_eq!(grant::parse_allowance("[]").unwrap_err().code, "grant_unknown");
}

// ---- the weekly figure Help shows ----------------------------------------------

#[test]
fn the_weekly_figure_is_only_a_live_weekly_budget() {
    let now = 1_000_000;
    // Live: the total, not the room left.
    assert_eq!(weekly_total(Some(&allowance(2_500_000, Some(3_000_000), 86_400)), now), Some(10_000_000));
    // Ended: none.
    assert_eq!(weekly_total(Some(&allowance(2_500_000, Some(3_000_000), 0)), now), None);
    assert_eq!(weekly_total(Some(&allowance(2_500_000, Some(3_000_000), -1)), now), None);
    // A console allowance has no weekly total.
    assert_eq!(weekly_total(Some(&allowance(2_500_000, None, 86_400)), now), None);
    // No allowance at all.
    assert_eq!(weekly_total(None, now), None);
}

#[test]
fn every_limit_this_app_asks_the_node_to_sign_is_within_the_node_bounds() {
    assert_eq!(STANDARD, Terms { weekly_msat: 17_500_000, daily_msat: 2_500_000, per_call_max_msat: 1_000_000, days: 7 });
    assert_eq!(asked(false, grant::SpendBounds::DEFAULT), STANDARD);
    assert_eq!(asked(true, grant::SpendBounds::DEFAULT), BETA);
    // The node's weekly-budget bounds, as compiled in here: a daily cap of at
    // most 2,500 sats, a per-payment cap of at most the daily cap, at most
    // seven days, and a week of at most the daily cap times the days.
    for t in [STANDARD, BETA, ASKED] {
        assert!(t.daily_msat <= NODE_WEEKLY_MAX_DAILY_MSAT, "{t:?}");
        assert!(t.per_call_max_msat <= t.daily_msat, "{t:?}");
        assert!(t.days <= NODE_WEEKLY_MAX_DAYS, "{t:?}");
        assert!(t.weekly_msat <= t.daily_msat * u64::from(t.days), "{t:?}");
    }
    // The requested beta figures are above what the node signs today. The
    // card does not shrink them quietly: it asks for the node's own ceiling,
    // stated as such, and its lines show the number that is signed.
    assert!(crate::budget::BETA_PER_PAYMENT_MSAT > NODE_WEEKLY_MAX_DAILY_MSAT);
    assert!(crate::budget::BETA_WEEK_MSAT > NODE_WEEKLY_MAX_DAILY_MSAT * u64::from(NODE_WEEKLY_MAX_DAYS));
    assert_eq!(BETA.per_call_max_msat, NODE_WEEKLY_MAX_DAILY_MSAT);
    assert_eq!(BETA.weekly_msat, NODE_WEEKLY_MAX_DAILY_MSAT * u64::from(NODE_WEEKLY_MAX_DAYS));
    let shown = lines(&BETA).join("\n");
    assert!(shown.contains(&bitsov_app::format::grouped_amount(BETA.per_call_max_msat)), "{shown}");
    // Never below what the card asked before.
    assert!(BETA.per_call_max_msat >= STANDARD.per_call_max_msat && BETA.weekly_msat >= STANDARD.weekly_msat);
}

#[test]
fn the_card_asks_what_the_box_allows_at_most_the_beta_figures() {
    let box_bounds = |per: u64, daily: u64, weekly: u64| grant::SpendBounds {
        per_payment_max_msat: per, daily_max_msat: daily, weekly_max_msat: weekly, max_msat_per_10_minutes: 12_100_000,
    };
    // A box with the beta [spend]: the owner's figures, never the box's 6,010 per payment;
    // 12,500 a day and 25,000 a week, two numbers.
    let beta = Terms { weekly_msat: 25_000_000, daily_msat: 12_500_000, per_call_max_msat: 6_000_000, days: 7 };
    assert_eq!(asked(true, grant::SpendBounds::BETA), beta);
    // A box raised further than the beta: still the owner's figures.
    assert_eq!(asked(true, grant::SpendBounds::HARD_MAX), beta);
    // A box that allows less: what it allows, each figure on its own.
    assert_eq!(asked(true, box_bounds(3_000_000, 10_000_000, 20_000_000)),
        Terms { weekly_msat: 20_000_000, daily_msat: 10_000_000, per_call_max_msat: 3_000_000, days: 7 });
    assert_eq!(asked(true, box_bounds(2_500_000, 2_500_000, 25_000_000)),
        Terms { weekly_msat: 17_500_000, daily_msat: 2_500_000, per_call_max_msat: 2_500_000, days: 7 });
    // Without the flag the card asks what it always asked, unless the box allows less.
    assert_eq!(asked(false, grant::SpendBounds::HARD_MAX), STANDARD);
    assert_eq!(asked(false, box_bounds(500_000, 2_000_000, 10_000_000)),
        Terms { weekly_msat: 10_000_000, daily_msat: 2_000_000, per_call_max_msat: 500_000, days: 7 });
    // Never above the box, in any figure, whatever it reports.
    for per in [1, 500_000, 2_500_000, 6_010_000] {
        for daily in [per, 2_500_000.max(per), 12_500_000, 25_000_000] {
            for weekly in [daily, 17_500_000.max(daily), 25_000_000] {
                let b = box_bounds(per, daily, weekly);
                for beta in [false, true] {
                    let t = asked(beta, b);
                    assert!(t.per_call_max_msat <= per && t.daily_msat <= daily && t.weekly_msat <= weekly, "{b:?} {t:?}");
                    assert!(t.per_call_max_msat <= t.daily_msat && t.weekly_msat <= t.daily_msat * u64::from(t.days), "{t:?}");
                }
            }
        }
    }
}

fn reported(bounds: grant::SpendBounds) -> Value {
    json!({"grant": null, "spend_bounds": bounds})
}

const BOX: &str = "02abababababababababababababababababababababababababababababababab";

/// What the host kept from an earlier read, for this box and pairing.
fn kept_before(state: &NodeState, bounds: Option<grant::SpendBounds>) {
    *state.node_id.lock().unwrap() = Some(BOX.into());
    *state.spend_bounds.lock().unwrap() = Some(KeptBounds { key: box_terms_key(state).unwrap(), bounds, old: false, weekly: None });
}

#[tokio::test]
async fn a_box_that_does_not_answer_its_terms_for_the_press_gets_nothing_signed() {
    let v = view(true);
    let shown = v["approval_message"].as_str().unwrap().to_owned();
    let caps = ["owner_device_approval_v1", CAPABILITY, SELF_CAPABILITY, grant::SPEND_BOUNDS_CAPABILITY];
    // No answer (an error answer here), or an answer without the bounds it says it reports.
    for reply in [(503, json!({"error": "unavailable"})), (200, json!({"grant": null}))] {
        let (state, seen, server) = scripted(vec![
            status_with(&caps),
            (line("GET", "/pair/device-keys"), 200, keys(1, &[KEY], None)),
            (line("GET", "/pair/grant"), reply.0, reply.1),
        ])
        .await;
        // The last report said more; it is kept as old, and never signed on.
        kept_before(&state, Some(grant::SpendBounds::BETA));
        let err = self_approve_with(&state, "requester", KEY, OP, &shown, |_, _| {
            panic!("signed on terms the box did not answer for this press");
            #[allow(unreachable_code)]
            std::future::ready(Ok(String::new()))
        })
        .await
        .unwrap_err();
        server.await.unwrap();
        assert_eq!(err.code, "box_quiet");
        assert!(seen.lock().unwrap().iter().all(|(l, _)| !l.contains("/pair/approval")));
        let kept = kept_bounds(&state).unwrap();
        assert_eq!((kept.bounds, kept.old), (Some(grant::SpendBounds::BETA), true));
    }
}

#[tokio::test]
async fn the_terms_signed_are_the_ones_the_box_reported_for_this_press() {
    let v = view(true);
    let shown = v["approval_message"].as_str().unwrap().to_owned();
    let caps = ["owner_device_approval_v1", CAPABILITY, SELF_CAPABILITY, grant::SPEND_BOUNDS_CAPABILITY];
    let lower = grant::SpendBounds { per_payment_max_msat: 500_000, daily_max_msat: 2_000_000, weekly_max_msat: 10_000_000, max_msat_per_10_minutes: 1_000_000 };
    let run = |earlier: grant::SpendBounds, now: grant::SpendBounds, approve: bool| {
        let v = v.clone();
        let shown = shown.clone();
        async move {
            let mut consumed = v.clone();
            consumed["status"] = json!("consumed");
            let read = line("GET", &format!("/pair/approval/{OP}"));
            let mut replies = vec![
                status_with(&caps),
                (line("GET", "/pair/device-keys"), 200, keys(1, &[KEY], None)),
                (line("GET", "/pair/grant"), 200, reported(now)),
                (read.clone(), 200, v.clone()),
            ];
            if approve {
                replies.push((read, 200, v.clone()));
                replies.push((line("POST", &format!("/pair/approval/{OP}/approve")), 200, consumed));
            }
            let (state, _seen, server) = scripted(replies).await;
            kept_before(&state, Some(earlier));
            let out = self_approve_with(&state, "requester", KEY, OP, &shown, |_, _| std::future::ready(Ok("3045".to_string()))).await;
            server.await.unwrap();
            assert_eq!(kept_bounds(&state).unwrap(), KeptBounds { key: box_terms_key(&state).unwrap(), bounds: Some(now), old: false, weekly: None });
            out
        }
    };
    // The request asks for this build's figures; the box now allows them, though its last report said less.
    assert!(run(lower, grant::SpendBounds::DEFAULT, true).await.is_ok());
    // The box now allows less than the request, though its last report allowed it: nothing is signed.
    assert_eq!(run(grant::SpendBounds::DEFAULT, lower, false).await.unwrap_err().code, "approval_changed");
}

#[test]
fn a_failed_read_keeps_this_box_and_pairings_report_as_old_and_another_ones_is_forgotten() {
    let state = NodeState::for_api("http://127.0.0.1:1/api/v1");
    *state.auth.lock().unwrap() = AuthMode::Paired(pairing::PairedSession {
        client_id: "requester".into(), scopes: vec!["read".into()], token: "t".into(), expires_at: now_unix() + 600,
    });
    *state.node_id.lock().unwrap() = Some(BOX.into());
    let weekly = budget::BoxBudgetView::of(&allowance(2_000_000, Some(9_000_000), 86_400), 1_000_000);
    assert!(weekly.is_some());
    let view = |s: &NodeState| { let k = kept_bounds(s); budget::SpendBoundsView::kept(k.as_ref().and_then(|k| k.bounds), k.is_some_and(|k| k.old)) };
    // Read with bounds: the box's figures, read now.
    keep_box_terms(&state, BoxTermsRead::Read { bounds: Some(grant::SpendBounds::BETA), weekly });
    assert_eq!((view(&state).bounds, view(&state).reported, view(&state).old), (grant::SpendBounds::BETA, true, false));
    assert_eq!(box_week(&state), weekly);
    // Read failed: the same box and pairing keep them, marked old; the live day and week are not kept.
    keep_box_terms(&state, BoxTermsRead::Failed);
    assert_eq!((view(&state).bounds, view(&state).reported, view(&state).old), (grant::SpendBounds::BETA, true, true));
    assert_eq!(box_week(&state), None);
    // Read, and no bounds: an older box, the defaults, not old.
    keep_box_terms(&state, BoxTermsRead::Read { bounds: None, weekly: None });
    assert_eq!((view(&state).bounds, view(&state).reported, view(&state).old), (grant::SpendBounds::DEFAULT, false, false));
    // Another pairing, or another box: the report is not theirs.
    keep_box_terms(&state, BoxTermsRead::Read { bounds: Some(grant::SpendBounds::BETA), weekly: None });
    if let AuthMode::Paired(s) = &mut *state.auth.lock().unwrap() { s.client_id = "renewed".into(); }
    assert_eq!(view(&state).bounds, grant::SpendBounds::DEFAULT);
    keep_box_terms(&state, BoxTermsRead::Failed);
    assert_eq!((view(&state).bounds, view(&state).reported, view(&state).old), (grant::SpendBounds::DEFAULT, false, true));
    keep_box_terms(&state, BoxTermsRead::Read { bounds: Some(grant::SpendBounds::BETA), weekly: None });
    *state.node_id.lock().unwrap() = Some("03cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd".into());
    assert_eq!(view(&state).bounds, grant::SpendBounds::DEFAULT);
    // A reset (no box): nothing kept.
    *state.node_id.lock().unwrap() = None;
    assert!(kept_bounds(&state).is_none());
}

#[test]
fn the_boxs_day_and_week_left_belong_to_the_box_and_pairing_that_read_them() {
    let state = NodeState::for_api("http://127.0.0.1:1/api/v1");
    *state.auth.lock().unwrap() = AuthMode::Paired(pairing::PairedSession {
        client_id: "requester".into(), scopes: vec!["read".into()], token: "t".into(), expires_at: now_unix() + 600,
    });
    *state.node_id.lock().unwrap() = Some(BOX.into());
    let weekly = budget::BoxBudgetView::of(&allowance(0, Some(0), 86_400), 1_000_000);
    assert!(weekly.is_some());
    keep_box_terms(&state, BoxTermsRead::Read { bounds: Some(grant::SpendBounds::BETA), weekly });
    assert_eq!(box_week(&state), weekly);
    // Another pairing: the last one's used-up day never blocks Confirm here.
    if let AuthMode::Paired(s) = &mut *state.auth.lock().unwrap() { s.client_id = "renewed".into(); }
    assert_eq!(box_week(&state), None);
    if let AuthMode::Paired(s) = &mut *state.auth.lock().unwrap() { s.client_id = "requester".into(); }
    assert_eq!(box_week(&state), weekly);
    // Another box, or a reset.
    *state.node_id.lock().unwrap() = Some("03cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd".into());
    assert_eq!(box_week(&state), None);
    *state.node_id.lock().unwrap() = None;
    assert_eq!(box_week(&state), None);
}
