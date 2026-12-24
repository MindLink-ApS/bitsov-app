// `regtest-test` is DEV ONLY: a build that also accepts a local regtest node, for
// end-to-end runs on a local mesh. It cannot reach a release build:
// - `regtest-test` without `debug_assertions` is a compile error (below), and
//   `scripts/test-regtest-test-release-guard.sh` proves it by compiling that combination;
// - every other build compiles `REGTEST_TEST_BUILD = false`, so regtest is refused.
// Mainnet is refused in every signet-only profile. Only the mainnet beta
// profile (the `mainnet-beta` feature AND its own identifier, src/profile.rs)
// expects mainnet, and it then refuses every other network.
#[cfg(all(feature = "regtest-test", not(debug_assertions)))]
compile_error!(
    "feature `regtest-test` is DEV ONLY: it accepts regtest nodes. \
     Release builds accept signet only."
);
#[cfg(all(feature = "mainnet-beta", feature = "regtest-test"))]
compile_error!("feature `mainnet-beta` cannot be combined with `regtest-test`.");

use serde::Serialize;

/// A profile that only connects to a box elsewhere (the remote test and the
/// mainnet beta) says so without naming either package.
pub(crate) const REMOTE_ONLY: &str = "This BitSov connects only to a box on another computer. It runs no box here.";
#[cfg_attr(any(mobile, feature = "mobile"), allow(dead_code))]
pub(crate) const REMOTE_ONLY_PAIR: &str = "Connect this BitSov to your box on another computer to continue.";

/// True only in a debug build with the non-default `regtest-test` feature.
pub(crate) const REGTEST_TEST_BUILD: bool = cfg!(all(debug_assertions, feature = "regtest-test"));

/// True in every iOS Simulator build (`aarch64-apple-ios-sim`, `x86_64-apple-ios`:
/// both `target_abi = "sim"`), debug or release, with or without features. The
/// Simulator shares the Mac's loopback, so such a build must not use a fixed
/// loopback port or probe one: whatever the Mac runs there would answer.
pub(crate) const SIMULATOR_BUILD: bool = cfg!(all(target_os = "ios", target_abi = "sim"));

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum NetworkRefusal {
    #[default]
    None,
    Mainnet,
    Unknown,
    Other,
    #[cfg_attr(feature = "mobile", allow(dead_code))]
    LocalUnavailable,
    /// The mainnet beta profile saw a node on another network.
    NotMainnet,
}

impl NetworkRefusal {
    pub(crate) fn reported(network: Option<&str>) -> Result<(), Self> {
        Self::reported_for(network, REGTEST_TEST_BUILD)
    }

    fn reported_for(network: Option<&str>, regtest_test_build: bool) -> Result<(), Self> {
        match network {
            Some("signet") => Ok(()),
            Some("regtest") if regtest_test_build => Ok(()),
            Some("bitcoin" | "mainnet") => Err(Self::Mainnet),
            None | Some("") => Err(Self::Unknown),
            Some(_) => Err(Self::Other),
        }
    }

    /// The check for a profile: `mainnet_only` expects mainnet and refuses
    /// every other network; otherwise the signet check above.
    pub(crate) fn reported_in(network: Option<&str>, mainnet_only: bool) -> Result<(), Self> {
        if !mainnet_only { return Self::reported(network); }
        match network {
            Some("bitcoin" | "mainnet") => Ok(()),
            None | Some("") => Err(Self::Unknown),
            Some(_) => Err(Self::NotMainnet),
        }
    }

    pub(crate) fn message_in(self, mainnet_only: bool) -> &'static str {
        match self {
            Self::Unknown | Self::Other if mainnet_only => "This mainnet build could not confirm a mainnet node.",
            Self::LocalUnavailable if mainnet_only => REMOTE_ONLY,
            _ => self.message(),
        }
    }

    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::None => "",
            Self::Mainnet => "This test version requires a signet node.",
            Self::Unknown | Self::Other => "This test version could not confirm a signet node.",
            Self::LocalUnavailable => "This test version cannot create a local node yet. Connect to a signet node.",
            Self::NotMainnet => "This mainnet build needs a mainnet node.",
        }
    }
}

/// The Touch ID text of the mainnet beta: one that says an amount also names the
/// network, in the same words in Danish and English. Every other text is as it was.
#[cfg(any(test, target_os = "ios", all(target_os = "macos", not(feature = "mobile"))))]
pub(crate) fn amounts_name_mainnet(reason: &str, mainnet_only: bool) -> String {
    let says_amount = [" sat", " msat"].iter().any(|unit| reason.contains(unit));
    if mainnet_only && says_amount { format!("{reason} · Bitcoin mainnet") } else { reason.to_owned() }
}

#[cfg(all(desktop, not(feature = "mobile")))]
pub(crate) fn check_config(config: &std::path::Path) -> Result<(), NetworkRefusal> {
    let text = std::fs::read_to_string(config).map_err(|_| NetworkRefusal::Unknown)?;
    let value: toml::Value = toml::from_str(&text).map_err(|_| NetworkRefusal::Unknown)?;
    if value.get("node").and_then(|v| v.get("allow_mainnet")).and_then(|v| v.as_bool()) == Some(true) {
        return Err(NetworkRefusal::Mainnet);
    }
    let lightning = value.get("lightning").ok_or(NetworkRefusal::Unknown)?;
    if lightning.get("backend").and_then(|v| v.as_str()) != Some("ldk") {
        return Err(NetworkRefusal::Unknown);
    }
    NetworkRefusal::reported(lightning.get("network").and_then(|v| v.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(feature = "regtest-test"))]
    #[test]
    fn default_build_refuses_regtest() {
        const { assert!(!REGTEST_TEST_BUILD) };
        assert_eq!(NetworkRefusal::reported(Some("regtest")), Err(NetworkRefusal::Other));
    }

    #[cfg(all(debug_assertions, feature = "regtest-test"))]
    #[test]
    fn regtest_test_build_accepts_regtest() {
        const { assert!(REGTEST_TEST_BUILD) };
        assert_eq!(NetworkRefusal::reported(Some("regtest")), Ok(()));
    }

    #[test]
    fn this_build_still_refuses_mainnet_and_keeps_signet() {
        assert_eq!(NetworkRefusal::reported(Some("signet")), Ok(()));
        for network in ["bitcoin", "mainnet"] {
            assert_eq!(NetworkRefusal::reported(Some(network)), Err(NetworkRefusal::Mainnet), "{network}");
        }
        assert_eq!(NetworkRefusal::reported(Some("testnet")), Err(NetworkRefusal::Other));
        assert_eq!(NetworkRefusal::reported(None), Err(NetworkRefusal::Unknown));
        assert_eq!(NetworkRefusal::reported(Some("")), Err(NetworkRefusal::Unknown));
    }

    #[test]
    fn mainnet_profile_accepts_mainnet_only() {
        for network in ["bitcoin", "mainnet"] {
            assert_eq!(NetworkRefusal::reported_in(Some(network), true), Ok(()), "{network}");
        }
        for network in ["signet", "regtest", "testnet", "Bitcoin", "mainnet "] {
            assert_eq!(NetworkRefusal::reported_in(Some(network), true), Err(NetworkRefusal::NotMainnet), "{network}");
        }
        assert_eq!(NetworkRefusal::reported_in(None, true), Err(NetworkRefusal::Unknown));
        assert_eq!(NetworkRefusal::reported_in(Some(""), true), Err(NetworkRefusal::Unknown));
        assert!(NetworkRefusal::Unknown.message_in(true).contains("mainnet node"));
        assert_eq!(NetworkRefusal::NotMainnet.message_in(true), "This mainnet build needs a mainnet node.");
        for refusal in [NetworkRefusal::Unknown, NetworkRefusal::Other, NetworkRefusal::LocalUnavailable, NetworkRefusal::NotMainnet] {
            let said = refusal.message_in(true).to_lowercase();
            assert!(!said.contains("test") && !said.contains("signet"), "{said}");
        }
        for said in [REMOTE_ONLY, REMOTE_ONLY_PAIR] {
            assert!(!said.to_lowercase().contains("test") && !said.contains("signet"), "{said}");
        }
    }

    #[test]
    fn a_touch_id_text_with_an_amount_names_the_network_only_on_mainnet() {
        for text in ["Pay 500 sats to 02ab…cd12, at most 505 sats with the fee. This payment only.", "Betal 1 sat til Kim (02ab…cd12), højst 1200 msat med gebyr."] {
            assert_eq!(amounts_name_mainnet(text, true), format!("{text} · Bitcoin mainnet"));
            assert_eq!(amounts_name_mainnet(text, false), text);
        }
        assert_eq!(amounts_name_mainnet("Unlock your BitSov home node", true), "Unlock your BitSov home node");
    }

    #[test]
    fn signet_profiles_still_refuse_mainnet() {
        let networks = [None, Some(""), Some("signet"), Some("bitcoin"), Some("mainnet"), Some("testnet"), Some("regtest")];
        for network in networks {
            assert_eq!(NetworkRefusal::reported_in(network, false), NetworkRefusal::reported(network), "{network:?}");
        }
        for network in ["bitcoin", "mainnet"] {
            assert_eq!(NetworkRefusal::reported_in(Some(network), false), Err(NetworkRefusal::Mainnet), "{network}");
        }
        for refusal in [NetworkRefusal::Mainnet, NetworkRefusal::Unknown, NetworkRefusal::Other, NetworkRefusal::LocalUnavailable] {
            assert_eq!(refusal.message_in(false), refusal.message());
        }
    }

    #[test]
    fn regtest_switch_changes_only_regtest() {
        let networks = [None, Some(""), Some("signet"), Some("bitcoin"), Some("mainnet"), Some("testnet"), Some("Regtest"), Some("regtest ")];
        for network in networks {
            assert_eq!(NetworkRefusal::reported_for(network, true), NetworkRefusal::reported_for(network, false), "{network:?}");
        }
        assert_eq!(NetworkRefusal::reported_for(Some("regtest"), false), Err(NetworkRefusal::Other));
        assert_eq!(NetworkRefusal::reported_for(Some("regtest"), true), Ok(()));
    }

    #[test]
    fn release_guard_is_in_place() {
        let source = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/network_policy.rs"),
        )
        .unwrap();
        let source = source.split("#[cfg(test)]").next().unwrap();
        assert!(source.contains(
            "#[cfg(all(feature = \"regtest-test\", not(debug_assertions)))]\ncompile_error!("
        ));
        assert!(source.contains(
            "pub(crate) const REGTEST_TEST_BUILD: bool = cfg!(all(debug_assertions, feature = \"regtest-test\"));"
        ));
        assert_eq!(source.matches("Some(\"regtest\")").count(), 1);
        assert!(source.contains("Some(\"regtest\") if regtest_test_build => Ok(()),"));
        let manifest = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml"),
        )
        .unwrap();
        assert!(manifest.contains("\ndefault = []\n"));
        assert!(manifest.contains("\nregtest-test = []\n"));
    }
}
