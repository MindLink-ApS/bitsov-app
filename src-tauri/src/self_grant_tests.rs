use super::*;

fn view() -> View {
    let mut v = View {
        op_id: "12345678-1234-1234-1234-123456789abc".into(),
        node: "fp1".into(),
        client_id: "c1".into(),
        key_id: "k1".into(),
        epoch: 3,
        budget_msat: 2_500_000,
        per_call_max_msat: 50_000,
        window_secs: WINDOW_SECS,
        nonce: "ab".repeat(16),
        expires_at: 1_790_000_300,
        approval_message: String::new(),
        status: "pending".into(),
    };
    v.approval_message = v.expected_message();
    v
}

const ASKED: Terms = Terms { budget_msat: 2_500_000, per_call_max_msat: 50_000, window_secs: WINDOW_SECS };

#[test]
fn the_message_is_the_node_format_byte_for_byte() {
    assert_eq!(
        view().approval_message,
        "bitsov-owner-present-grant-v1\nkind:spend_grant\nmessage_version:1\nnode:fp1\nclient:c1\ndevice:k1\nepoch:3\nop:12345678-1234-1234-1234-123456789abc\nbudget_msat:2500000\nper_call_max_msat:50000\nwindow_secs:86400\nrecipient:-\nexpires_at:1790000300\nnonce:abababababababababababababababab"
    );
}

#[test]
fn the_prompt_is_built_only_from_the_node_fields() {
    assert_eq!(
        checked(&view(), "c1", "k1", &ASKED).unwrap(),
        "approve paying up to 2\u{202f}500 sats today, at most 50 sats per payment"
    );
}

#[test]
fn any_difference_from_what_was_asked_or_from_the_bytes_is_refused() {
    let mut cases: Vec<(View, &str, &str)> = Vec::new();
    let mut v = view();
    v.approval_message.push('\n');
    cases.push((v, "c1", "k1"));
    let mut v = view();
    v.approval_message = v.approval_message.replace('\n', "\r\n");
    cases.push((v, "c1", "k1"));
    let mut v = view();
    v.budget_msat = 2_400_000;
    v.approval_message = v.expected_message();
    cases.push((v, "c1", "k1"));
    let mut v = view();
    v.per_call_max_msat = 60_000;
    v.approval_message = v.expected_message();
    cases.push((v, "c1", "k1"));
    let mut v = view();
    v.window_secs = 3600;
    v.approval_message = v.expected_message();
    cases.push((v, "c1", "k1"));
    let mut v = view();
    v.status = "consumed".into();
    cases.push((v, "c1", "k1"));
    // Another pairing's or another key's request.
    cases.push((view(), "c2", "k1"));
    cases.push((view(), "c1", "k2"));
    // A v1-domain message for the same terms.
    let mut v = view();
    v.approval_message = v.approval_message.replacen("bitsov-owner-present-grant-v1", "bitsov-owner-approval-v1", 1);
    cases.push((v, "c1", "k1"));
    for (i, (v, client, key)) in cases.iter().enumerate() {
        assert_eq!(checked(v, client, key, &ASKED).unwrap_err().code, "approval_changed", "case {i}");
    }
}

#[test]
fn a_view_with_extra_fields_is_not_read() {
    let mut value = serde_json::to_value(serde_json::json!({
        "op_id": "12345678-1234-1234-1234-123456789abc", "node": "fp1", "client_id": "c1", "key_id": "k1",
        "epoch": 3, "budget_msat": 1, "per_call_max_msat": 1, "window_secs": 60, "nonce": "ab",
        "expires_at": 1, "approval_message": "m", "status": "pending"
    }))
    .unwrap();
    assert!(decode_view(&value.to_string()).is_ok());
    value["prompt"] = "approve anything".into();
    assert_eq!(decode_view(&value.to_string()).unwrap_err().code, "approval_changed");
}

#[test]
fn terms_never_exceed_what_the_node_reported() {
    let status = |available_msat, ceiling_msat, per_payment_max_msat| Status {
        available: true,
        reason: None,
        ceiling_msat,
        per_payment_max_msat,
        available_msat,
        cooldown_until: None,
    };
    assert_eq!(terms(&status(2_500_000, 2_500_000, 50_000), None), Some(ASKED));
    assert_eq!(terms(&status(2_500_000, 2_500_000, 50_000), Some(500_000)).unwrap().budget_msat, 500_000);
    assert_eq!(terms(&status(2_500_000, 2_500_000, 50_000), Some(9_000_000)).unwrap().budget_msat, 2_500_000);
    assert_eq!(
        terms(&status(1_000, 2_500_000, 50_000), None),
        Some(Terms { budget_msat: 1_000, per_call_max_msat: 1_000, window_secs: WINDOW_SECS })
    );
    assert_eq!(terms(&status(9_000_000, 2_500_000, 50_000), None).unwrap().budget_msat, 2_500_000);
    assert_eq!(terms(&status(0, 2_500_000, 50_000), None), None);
}

#[test]
fn operation_ids_cannot_change_routes() {
    assert_eq!(op_path("12345678-1234-1234-1234-123456789abc").unwrap(), "/pair/self-grant/12345678-1234-1234-1234-123456789abc");
    for id in ["", "../grant", "abc?x=y", "12345678-1234-1234-1234-123456789abc/approve", "%2f"] {
        assert!(op_path(id).is_err(), "{id}");
    }
}

#[test]
fn node_refusals_are_plain_codes_and_never_echo_the_body() {
    for (reason, code) in [
        ("approval_over_ceiling", "self_grant_over_ceiling"),
        ("approval_key_cooldown", "self_grant_cooldown"),
        ("approval_not_single_owner", "self_grant_second_device"),
        ("approval_self_grant_live", "self_grant_running"),
        ("owner_present_unavailable", "self_grant_unavailable"),
        ("approval_signature", "approval_forbidden"),
        ("approval_expired", "approval_expired"),
    ] {
        let err = node_refusal(409, &serde_json::json!({"error": "secret body", "reason": reason}).to_string());
        assert_eq!(err.code, code, "{reason}");
        assert!(!err.message.contains("secret body"));
    }
    assert_eq!(node_refusal(403, r#"{"reason":"seed_password_not_typed"}"#).code, "device_approvals_off");
    assert_eq!(node_refusal(500, "<html>").code, "node");
}

#[test]
fn no_screen_text_names_a_command_a_code_or_the_seed() {
    for reason in ["over_ceiling", "cooldown", "second_device", "running", "no_touch_id", "changed", "off"] {
        let message = refusal(reason).message.to_lowercase();
        for word in ["konsensus", "terminal", "command", "code", "seed", "grant", "token"] {
            assert!(!message.contains(word), "{reason}: {message}");
        }
    }
}
