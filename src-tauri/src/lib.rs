//! Library surface and Tauri entry point for the BitSov app.

#![forbid(unsafe_code)]

// Keep existing absolute paths (`bitsov_app::…`) valid now that the former
// binary implementation is compiled as part of this library.
extern crate self as bitsov_app;

pub mod act;
pub mod format;
pub mod budget;
pub mod mainnet_limits;
pub mod funding_cap;
pub mod grant;
pub mod introduction;
pub mod invite_address;
pub mod tailscale_mac;
pub mod front_door;
pub mod porch;
pub mod sponsor;
pub mod starter;
#[cfg(test)]
mod build_network;
pub mod box_version;
pub mod ai;
pub mod spend_journal;
// Not wired: MCP client grant checker (docs/AI-MCP-DESIGN.md). Test builds
// and the off-by-default `mcp-grant` feature only; no command, no listener.
#[cfg(any(test, feature = "mcp-grant"))]
pub mod mcp;
pub mod control;
pub mod jarvis;
pub mod at_rest;
#[cfg(windows)]
mod private_fs;
#[cfg(any(target_os = "ios", all(target_os = "macos", not(feature = "mobile")), all(test, unix)))]
mod apple_key_material;
pub mod box_http;
pub mod pairing;
mod trust;
#[cfg(all(test, unix))]
mod store_matrix;
#[cfg(all(test, unix))]
mod store_fail_closed_tests;
mod profile;
mod network_policy;
#[cfg(any(target_os = "ios", all(test, unix)))]
mod ios_install;
pub mod remote_access;
pub mod sas;
pub mod delegation;
pub mod second_device;

pub mod connection_retry;

pub mod home_node;

mod app;
mod phone_recovery;
mod file_save_android;
mod alert_sound;

#[cfg(any(target_os = "android", test))]
mod android_network;

#[cfg(target_os = "android")]
mod pairing_link_mobile;

#[cfg(any(target_os = "ios", test))]
mod pairing_link_ios;

/// Which profile built this binary, kept in it for `scripts/ios-archive-guard.sh`:
/// a TestFlight archive must say release. A debug build turns on the web view
/// inspector (wry enables it with debug assertions).
#[used]
static BUILD_PROFILE: &str = if cfg!(debug_assertions) { "bitsov-build-profile=debug" } else { "bitsov-build-profile=release" };

/// Start the desktop shell or mobile client.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Referenced here so the linker keeps the marker in every app binary.
    std::hint::black_box(BUILD_PROFILE);
    app::entry();
}

/// Headless packaging check; call before initializing the application runtime.
#[cfg(all(not(test), target_os = "macos", not(feature = "mobile")))]
pub use pairing::key::SmokeOutcome;

/// A Mac without a Secure Enclave is a named refusal (exit 3), not a failure.
#[cfg(all(not(test), target_os = "macos", not(feature = "mobile")))]
pub fn mac_keychain_smoke_test() -> Result<SmokeOutcome, String> {
    pairing::key::storage_smoke_test()
}
