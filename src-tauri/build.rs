include!("src/build_network.rs");
include!("src/box_version.rs");

/// The identifier the packaging tool builds with: the one in the settings it
/// merges in (TAURI_CONFIG), else tauri.conf.json's. `None` outside that tool.
fn packaged_identifier() -> Option<String> {
    let read = |text: &str| serde_json::from_str::<serde_json::Value>(text).ok()?["identifier"].as_str().map(str::to_owned);
    let merged = std::env::var("TAURI_CONFIG").ok().filter(|c| !c.is_empty())?;
    read(&merged).or_else(|| read(&std::fs::read_to_string("tauri.conf.json").ok()?))
}

fn main() {
    // Same parent-process rule as vite.config.ts (`n4Flag`): the starter balance
    // is on only in a build for a test network. The value set here is the one
    // the host's option_env!("VITE_STARTER_BALANCE") reads.
    println!("cargo:rerun-if-env-changed=VITE_STARTER_BALANCE");
    // Beta spend limits (budget::beta_spend_limits): read with option_env!.
    println!("cargo:rerun-if-env-changed=VITE_BETA_SPEND_LIMITS");
    // The most a box may hold (funding_cap): the host reads the page's own setting with option_env!.
    println!("cargo:rerun-if-env-changed=VITE_BETA_FUNDING_CAP_SATS");
    println!("cargo:rerun-if-env-changed=BITSOV_BUILD_NETWORK");
    // The box version this checkout bundles (box_version.rs): what its config may hold.
    println!("cargo:rerun-if-changed=../scripts/fetch-node-sidecar.sh");
    let fetch = std::fs::read_to_string("../scripts/fetch-node-sidecar.sh").unwrap_or_default();
    println!("cargo:rustc-env=BITSOV_PINNED_NODE_TAG={}", pinned_node_tag(&fetch).unwrap_or(""));
    let network = std::env::var("BITSOV_BUILD_NETWORK").ok();
    // Real bitcoin: the network flag, the `mainnet-beta` feature and the package's
    // identifier say so together, or none of them does (build_network.rs).
    println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
    let identifier = packaged_identifier();
    if let Err(error) = mainnet_beta_build(MainnetInputs {
        network: network.as_deref(),
        feature: std::env::var_os("CARGO_FEATURE_MAINNET_BETA").is_some(),
        identifier: identifier.as_deref(),
        release: std::env::var("PROFILE").as_deref() == Ok("release"),
        phone: std::env::var_os("CARGO_FEATURE_MOBILE").is_some()
            || matches!(std::env::var("CARGO_CFG_TARGET_OS").as_deref(), Ok("ios" | "android")),
        test_limits: std::env::var("VITE_BETA_SPEND_LIMITS").as_deref() == Ok("1"),
        funding_cap: std::env::var("VITE_BETA_FUNDING_CAP_SATS").ok().as_deref(),
    }) {
        panic!("{error}");
    }
    let starter = std::env::var("VITE_STARTER_BALANCE").ok();
    let starter_on = match starter_balance_build(network.as_deref(), starter.as_deref()) {
        Some(on) => {
            println!("cargo:rustc-env=VITE_STARTER_BALANCE={}", if on { "1" } else { "0" });
            on
        }
        None => panic!("VITE_STARTER_BALANCE=1 needs BITSOV_BUILD_NETWORK=signet or regtest. A build for any other network keeps the onboarding flags off."),
    };
    // The starter hub every box of this build is given (see build_network.rs). A
    // build with the starter balance on must name a valid one; the host reads the
    // checked values with option_env!.
    for name in STARTER_HUB_ENV {
        println!("cargo:rerun-if-env-changed={name}");
    }
    let hub_values = STARTER_HUB_ENV.map(|name| std::env::var(name).ok());
    let hub = starter_hub_build(network.as_deref(), starter_on, hub_values.each_ref().map(|v| v.as_deref()))
        .unwrap_or_else(|error| panic!("{error}"));
    let emitted = match &hub {
        Some(hub) => [hub.node_id.as_str(), hub.addr.as_str(), hub.ln_pubkey.as_str(), hub.ln_addr.as_str()],
        None => [""; 4],
    };
    for (name, value) in STARTER_HUB_ENV.iter().zip(emitted) {
        println!("cargo:rustc-env={name}={value}");
    }
    println!("cargo:rerun-if-env-changed=VITE_CALL_SEAL");
    println!("cargo:rerun-if-changed=capabilities");
    println!("cargo:rerun-if-changed=mobile-capabilities");

    println!("cargo:rerun-if-changed=capabilities-call-seal");
    println!("cargo:rerun-if-changed=mobile-capabilities-call-seal");
    // Call sealing is one switch for both halves: the renderer's VITE_CALL_SEAL
    // and the host's `call-seal` feature. Refuse a build with only one of them.
    let call_seal = std::env::var_os("CARGO_FEATURE_CALL_SEAL").is_some();
    let call_seal_env = std::env::var("VITE_CALL_SEAL").ok().as_deref() == Some("sealed");
    if call_seal != call_seal_env {
        panic!("call sealing needs both the `call-seal` feature and VITE_CALL_SEAL=sealed, or neither");
    }

    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let mobile_feature = std::env::var_os("CARGO_FEATURE_MOBILE").is_some();

    // Listing the commands opts out of Tauri's default allow-all for app commands.
    // Each name gets `allow-<slug>` and `deny-<slug>` permissions. Only the main
    // window capability grants the allows. Do not grant the deny permissions:
    // Tauri 2.11 applies a command deny to every window.
    //
    // The default permissions glob would also read `permissions/autogenerated`
    // and define each permission twice. This pattern matches no extra files.
    const APP_COMMANDS: &[&str] = &[
            "node_status",
            "node_unlock",
            "node_unlock_password",
            "node_unlock_remember",
            "remote_owner_setup",
            "local_owner_create",
            "local_owner_cancel",
            "local_owner_finalize",
            "local_owner_reconcile",
            "app_quit",
            "box_start_again",
            "node_setup_local",
            "node_repair_initialized",
            "node_repair_price_floor",
            "fund_state",
            "fund_start",
            "funding_address",
            "payments_balance",
            "identity_restore",
            "pairing_status",
            "trust_acknowledge",
            "pairing_retry",
            "remote_access_preview",
            "remote_access_import",
            "remote_access_connect",
            "pairing_link_take",
            "open_app_settings",
            "open_tailscale",
            "open_privacy_settings",
            "secure_setup_retry",
            "remote_access_forget",
            "node_overview",
            "live_link",
            "peers_list",
            "rooms_list",
            "room_members",
            "messages_list",
            "message_delivery",
            "room_thread",
            "price_quote",
            "first_contact_quote",
            "introduction_mine",
            "invite_address_mine",
            "account_first_name",
            "tailscale_state",
            "contact_reach",
            "tailscale_open_app",
            "tailscale_open_download",
            "introduction_read",
            "introduction_open",
            "front_door_mine",
            "front_door_read",
            "front_door_open",
            "front_door_publish",
            "front_door_hash_bytes",
            "sponsor_status",
            "sponsor_offer",
            "sponsor_candidate",
            "sponsor_owner_approval",
            "sponsor_reconcile",
            "sponsor_cancel",
            "sponsor_request",
            "sponsor_request_status",
            "first_contact_request",
            "first_contact_status",
            "first_contact_cancel",
            "payments_overview",
            "starter_current",
            "starter_request",
            "energy_read",
            "membrane_read",
            "spend_status",
            "spend_request",
            "spend_lock",
            "spend_cancel",
            "owner_approval_request",
            "owner_approval_status",
            "owner_approvals_pending",
            "owner_approval_approve",
            "weekly_budget_self_approve",
            "first_contact_self_approve",
            "first_contact_self_withdraw",
            "invite_own_ask",
            "invite_own_approve",
            "invite_own_settle",
            "invites_open",
            "weekly_budget_open",
            "weekly_budget_figure",
            "owner_device_keys",
            "paired_devices",
            "add_device",
            "join_device",
            "device_key_status",
            "device_key_register",
            "device_key_cancel",
            "relation_approve",
            "spend_reconcile",
            "op_list",
            "op_end_call",
            "op_repair_call_index",
            "op_close_call",
            "budget_status",
            "budget_approve",
            "budget_set",
            "budget_pause",
            "budget_resume",
            "message_send",
            "message_retry",
            "spend_dismiss_undelivered",
            "room_quote",
            "invoice_create",
            "invoice_amount",
            "invoice_status",
            "payment_records",
            "payment_outcome",
            "payment_pay",
            "payment_pay_once",
            "payment_keysend",
            "invite_create",
            "invite_redeem",
            "file_price",
            "file_send",
            "voice_note_fetch",
            "file_fetch",
            "file_save",
            "call_audio_session",
            "call_quote",
            "call_signal",
            "call_free_reply",
            "call_status",
            "call_block",
            "call_hold",
            "call_go_on",
            "call_media_open",
            "call_media_send",
            "call_media_video_send",
            "call_media_close",
            "call_media_stats",
            "porch_quote",
            "porch_read",
            "porch_cards",
            "ai_read",
            "ai_providers",
            "ai_disclose",
            "ai_send",
            "ai_cancel",
            "ai_local_status",
            "ai_local_select",
            "ai_local_clear",
            "window_hide",
            "tray_ring_state",
    ];
    // Present only in a call-seal build; without it they are not app commands at all.
    const CALL_SEAL_COMMANDS: &[&str] = &["call_seal_offer", "call_seal_answer", "call_seal_accept", "call_seal_cancel"];
    // Present only in an `mcp-grant` desktop build (the AI apps switch). The
    // app grants them to the main window at runtime, so no capability file
    // names them and a build without the feature has no such permission.
    const MCP_COMMANDS: &[&str] = &[
        "mcp_status",
        "mcp_set_enabled",
        "mcp_open_pairing",
        "mcp_close_pairing",
        "mcp_pending",
        "mcp_approve",
        "mcp_deny",
        "mcp_clients",
        "mcp_revoke",
        "mcp_save_again",
        "mcp_stop_all",
        "mcp_audit",
        "mcp_reset_clients",
    ];
    let mcp = std::env::var_os("CARGO_FEATURE_MCP_GRANT").is_some()
        && !matches!(target_os.as_str(), "ios" | "android")
        && !mobile_feature;
    let mut commands: Vec<&'static str> = APP_COMMANDS.to_vec();
    // tauri-build reads every file in permissions/autogenerated, so a build
    // with one of these features in this checkout would leave its files behind.
    for (on, extra) in [(call_seal, CALL_SEAL_COMMANDS), (mcp, MCP_COMMANDS)] {
        if on {
            commands.extend_from_slice(extra);
        } else {
            for command in extra {
                let _ = std::fs::remove_file(format!("permissions/autogenerated/{command}.toml"));
            }
        }
    }
    let commands: &'static [&'static str] = Vec::leak(commands);
    let manifest = tauri_build::AppManifest::new()
        .commands(commands)
        .permissions_path_pattern("./permissions/manual/**/*");

    let mut attributes = tauri_build::Attributes::new().app_manifest(manifest);
    // Release bundles keep only capabilities scoped to the main window. The assistant window is not
    // created in release, and a window with no capability has no grants. Debug
    // and test builds still compile capabilities/assistant.json so the ACL test
    // can resolve that label.
    // A call-seal build also reads the *-call-seal directory beside each set.
    let release = std::env::var("PROFILE").as_deref() == Ok("release");
    if matches!(target_os.as_str(), "ios" | "android") || mobile_feature {
        attributes = attributes.capabilities_path_pattern(if call_seal { "./mobile-capabilities*/default*.json" } else { "./mobile-capabilities/default.json" });
    } else if release {
        attributes = attributes.capabilities_path_pattern(if call_seal { "./capabilities*/default*.json" } else { "./capabilities/default*.json" });
    } else if call_seal {
        attributes = attributes.capabilities_path_pattern("./capabilities*/**/*");
    }

    if let Err(error) = tauri_build::try_build(attributes) {
        panic!("failed to run tauri-build: {error}");
    }
}
