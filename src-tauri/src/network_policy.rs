// `regtest-test` is DEV ONLY: a build that also accepts a local regtest node, for
// end-to-end runs on a local mesh. It cannot reach a release build:
// - `regtest-test` without `debug_assertions` is a compile error (below), and
//   `scripts/test-regtest-test-release-guard.sh` proves it by compiling that combination;
// - every other build compiles `REGTEST_TEST_BUILD = false`, so regtest is refused.
// Mainnet is refused in every build.
#[cfg(all(feature = "regtest-test", not(debug_assertions)))]
compile_error!(
    "feature `regtest-test` is DEV ONLY: it accepts regtest nodes. \
     Release builds accept signet only."
);

use serde::Serialize;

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

    /// The node itself reported a network this build refuses. An unreadable
    /// report (`Unknown`) may be an outage and is retried; this is not.
    pub(crate) fn reported_by_node(self) -> bool {
        matches!(self, Self::Mainnet | Self::Other)
    }

    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::None => "",
            Self::Mainnet => "This test version requires a signet node.",
            Self::Unknown | Self::Other => "This test version could not confirm a signet node.",
            Self::LocalUnavailable => "This test version cannot create a local node yet. Connect to a signet node.",
        }
    }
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
