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
