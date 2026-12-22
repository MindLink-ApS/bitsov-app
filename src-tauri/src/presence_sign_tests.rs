//! The production signer decides Touch ID from the signed bytes. These tests
//! use a dummy key blob: the presence is decided and recorded before any
//! signature is attempted, so no Keychain, enclave or prompt is reached.
use super::*;
use presence::Presence;

fn first_contact(max_total_msat: u64) -> String {
    format!(
        "bitsov-owner-approval-v1\nnode:fp\nkind:first_contact\nclient:me\nclient_pubkey:AB\nepoch:2\ngrant_op:op-live\nrecipient:{}\nmax_total_msat:{max_total_msat}\nbudget_msat:{max_total_msat}\nper_call_max_msat:-\nwindow_secs:-\nop_id:op\nnonce:ab\nexpires_at:1790000300\nself_approval:true",
        "ab".repeat(32)
    )
}

fn weekly(weekly_msat: u64) -> String {
    format!(
        "bitsov-owner-approval-v1\nnode:fp\nkind:weekly_budget\nclient:me\nclient_pubkey:AB\nepoch:2\ngrant_op:-\nrecipient:-\nmax_total_msat:{weekly_msat}\nbudget_msat:{weekly_msat}\nper_call_max_msat:700000\nwindow_secs:604800\nop_id:op\nnonce:ab\nexpires_at:1790000300\ndaily_msat:2500000\nself_approval:true"
    )
}

async fn asked(blob: &[u8], message: String) -> Presence {
    let _ = device_sign(blob.to_vec(), message, "test".into()).await;
    presence::last_signed(blob).expect("the signer decided before signing")
}

fn key(tag: u8) -> Vec<u8> {
    let mut blob = vec![tag; 32];
    blob.extend_from_slice(&std::process::id().to_be_bytes());
    blob
}

#[tokio::test]
async fn an_in_ceiling_first_contact_asks_for_no_biometry() {
    let blob = key(0x41);
    assert_eq!(asked(&blob, first_contact(100_000)).await, Presence::Unlocked);
    assert!(!needs_biometry(Presence::Unlocked, None));
    // A small first payment cannot hide a contact budget over the ceiling.
    let hidden = first_contact(100_000).replace("budget_msat:100000", "budget_msat:25001000");
    assert_eq!(asked(&key(0x45), hidden).await, Presence::Biometric);
    let missing = first_contact(100_000).replace("budget_msat:100000", "budget_msat:-");
    assert_eq!(asked(&key(0x46), missing).await, Presence::Biometric);
}

#[tokio::test]
async fn a_contact_envelope_in_ceiling_asks_for_no_biometry() {
    let blob = key(0x42);
    let intent = device::Intent::contact("k", &"cd".repeat(32), device::DEFAULT_BUDGET_MSAT, 6_000, now_unix()).unwrap();
    let message = device::intent_message("fp", "me", &intent);
    assert_eq!(asked(&blob, message).await, Presence::Unlocked);
}

#[tokio::test]
async fn over_the_weekly_ceiling_still_asks_for_touch_id() {
    let blob = key(0x43);
    assert_eq!(asked(&blob, weekly(presence::WEEKLY_CEILING_MSAT + 1)).await, Presence::Biometric);
    // The beta card of 25,000 sats is the ceiling itself. First contacts
    // inside it are paid from it and add nothing.
    assert_eq!(asked(&blob, weekly(25_000_000)).await, Presence::Unlocked);
    for _ in 0..50 {
        assert_eq!(asked(&blob, first_contact(500_000)).await, Presence::Unlocked);
    }
    // A contact envelope is money of its own: on top of the card it asks.
    let intent = device::Intent::contact("k", &"cd".repeat(32), device::DEFAULT_BUDGET_MSAT, 6_000, now_unix()).unwrap();
    assert_eq!(asked(&blob, device::intent_message("fp", "me", &intent)).await, Presence::Biometric);
    // So does a second card.
    assert_eq!(asked(&blob, weekly(2_500_000)).await, Presence::Biometric);
    assert!(needs_biometry(Presence::Biometric, None));
}

#[tokio::test]
async fn pairing_and_new_clients_still_ask_for_touch_id() {
    let blob = key(0x44);
    for message in [
        device::registration_message("fp", "me", "04ab"),
        bitsov_app::sas::registration_message("fp", "me", "04ab", &blake3::hash(b"sas")),
        bitsov_app::delegation::ticket_message(&"ab".repeat(16), &"cd".repeat(32)).unwrap(),
        bitsov_app::second_device::ticket_message(&"ab".repeat(16), &"cd".repeat(32)).unwrap(),
        "bitsov-node-unlock-v1\nnode:fp\nclient:me\nepoch:0\nkey:k\nchallenge:n\nbox_transport:b".into(),
        first_contact(1).replace("kind:first_contact", "kind:spend_grant"),
        first_contact(1).replace("kind:first_contact", "kind:breaker_reset"),
    ] {
        assert_eq!(asked(&blob, message.clone()).await, Presence::Biometric, "{message}");
    }
    // The setup registration asks; its first unlock reuses that approval.
    assert!(needs_biometry(Presence::Biometric, Some(false)));
    assert!(!needs_biometry(Presence::Biometric, Some(true)));
}

#[test]
fn tests_and_other_platforms_keep_the_biometric_policy() {
    assert_eq!(production_device_policy(), device_key::Policy::Biometry);
    assert_eq!(*NodeState::for_api("http://127.0.0.1:1/api/v1").device_policy.lock().unwrap(), device_key::Policy::Biometry);
}

/// `approval_prompts` on this key's own tally, as on an unlocked Mac with a
/// key made to sign there without a prompt, paired as `client`.
fn prompts(blob: &[u8], kind: &str, budget: Option<u64>, client: &str) -> bool {
    approval_prompts_with(kind, budget, true, Some((presence_scope(&blob.to_vec()), true)), Some(client), now_unix())
}

#[tokio::test]
async fn the_question_answers_what_the_signer_then_does() {
    let blob = key(0x51);
    let card = weekly(weekly_budget::ASKED.weekly_msat);
    // Under the ceiling: no sheet, and the signer agrees.
    assert!(!prompts(&blob, "weekly_budget", None, "me"));
    assert_eq!(asked(&blob, card.clone()).await, Presence::Unlocked);
    // A first contact inside that card, of the same pairing: no sheet.
    assert!(!prompts(&blob, "first_contact", Some(500_000), "me"));
    assert_eq!(asked(&blob, first_contact(500_000)).await, Presence::Unlocked);
    // Over the ceiling: a second card asks, and the signer agrees.
    assert!(prompts(&blob, "weekly_budget", None, "me"));
    assert_eq!(asked(&blob, card).await, Presence::Biometric);
    // A first contact without a contact budget always asks.
    assert!(prompts(&blob, "first_contact", None, "me"));
    let missing = first_contact(100_000).replace("budget_msat:100000", "budget_msat:-");
    assert_eq!(asked(&blob, missing).await, Presence::Biometric);
}

#[tokio::test]
async fn a_new_or_outside_client_is_asked_for() {
    let blob = key(0x52);
    assert_eq!(asked(&blob, weekly(weekly_budget::ASKED.weekly_msat)).await, Presence::Unlocked);
    // Another client has no card here: its contact counts on its own.
    assert!(prompts(&blob, "first_contact", Some(10_000_000), "other"));
    let outside = first_contact(10_000_000).replace("client:me\n", "client:other\n");
    assert_eq!(asked(&blob, outside).await, Presence::Biometric);
    // Pairing, new devices or clients, grants and unknown kinds always ask.
    for kind in ["", "pairing", "add_device", "device_register", "spend_grant", "breaker_reset", "relation", "WEEKLY_BUDGET"] {
        assert!(prompts(&key(0x53), kind, Some(1), "me"), "{kind}");
    }
}

#[test]
fn a_locked_mac_an_older_key_or_no_pairing_is_asked_for() {
    let blob = key(0x54);
    let scope = || Some((presence_scope(&blob), true));
    let now = now_unix();
    assert!(!approval_prompts_with("weekly_budget", None, true, scope(), Some("me"), now));
    // Screen locked or off the console.
    assert!(approval_prompts_with("weekly_budget", None, false, scope(), Some("me"), now));
    // A key made before the unlocked-Mac policy asks on every use.
    assert!(approval_prompts_with("weekly_budget", None, true, Some((presence_scope(&blob), false)), Some("me"), now));
    // No registered key, or no paired owner session.
    assert!(approval_prompts_with("weekly_budget", None, true, None, Some("me"), now));
    assert!(approval_prompts_with("weekly_budget", None, true, scope(), None, now));
}

#[tokio::test]
async fn asking_a_hundred_times_changes_nothing() {
    let blob = key(0x55);
    for _ in 0..100 {
        assert!(!prompts(&blob, "weekly_budget", None, "me"));
        assert!(!prompts(&blob, "first_contact", Some(25_000_000), "me"));
    }
    // Nothing was counted: the full ceiling is still there for a lone contact.
    let full = first_contact(100_000).replace("budget_msat:100000", "budget_msat:25000000");
    assert_eq!(asked(&blob, full).await, Presence::Unlocked);
    assert!(prompts(&blob, "weekly_budget", None, "me"));
}

#[test]
fn the_probe_is_a_message_the_signer_reads() {
    let now = 1_790_000_000;
    let weekly = approval_probe("weekly_budget", None, "me", None, now).unwrap();
    let t = weekly_budget::ASKED;
    assert!(matches!(presence::classify(&weekly), Some(presence::Ask::Card { msat, .. }) if msat == t.weekly_msat));
    let pairing = "node:fp\nclient:me\nclient_pubkey:AB\nepoch:2".to_string();
    let contact = approval_probe("first_contact", Some(500_000), "me", Some(pairing.clone()), now).unwrap();
    assert!(matches!(presence::classify(&contact), Some(presence::Ask::Contact { msat: 500_000, pairing: p, .. }) if p == pairing));
    assert_eq!(approval_probe("first_contact", None, "me", None, now), None);
    assert_eq!(approval_probe("spend_grant", Some(1), "me", None, now), None);
}

/// Only the main window may ask; the assistant window gets no answer.
#[test]
fn only_the_main_window_may_ask() {
    let app = tauri::test::mock_builder()
        .manage(NodeState::for_api("http://127.0.0.1:1/api/v1"))
        .invoke_handler(tauri::generate_handler![super::approval_prompts])
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let ask = |label: &str| {
        let window = tauri::WebviewWindowBuilder::new(&app, label, Default::default()).build().unwrap();
        tauri::test::get_ipc_response(&window, tauri::webview::InvokeRequest {
            cmd: "approval_prompts".into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: (if cfg!(windows) { concat!("http", "://tauri.localhost") } else { "tauri://localhost" }).parse().unwrap(),
            body: tauri::ipc::InvokeBody::Json(serde_json::json!({ "kind": "weekly_budget" })),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.into(),
        })
    };
    for label in ["assistant", "call-seal", "mcp"] {
        let refused = ask(label).expect_err(label);
        assert!(format!("{refused:?}").contains("only available to the main window"), "{label}: {refused:?}");
    }
    // The main window gets an answer: unpaired, so a sheet will come.
    let answer = ask("main").expect("main window");
    assert!(answer.deserialize::<bool>().unwrap());
}
