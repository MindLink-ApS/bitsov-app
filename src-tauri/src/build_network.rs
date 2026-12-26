// The host half of the onboarding flag rule in vite.config.ts (`n4Flag`).
// build.rs includes this file; the library compiles it only for its tests.
//
// The six onboarding flags are on only in a build for a test network
// (BITSOV_BUILD_NETWORK=signet or regtest). The host reads one of them,
// VITE_STARTER_BALANCE. Every other build has it off, and asking for it there
// stops the build.

/// Whether the parent build process names a test network.
pub fn test_network_build(network: Option<&str>) -> bool {
    matches!(network, Some("signet") | Some("regtest"))
}

/// The identifier of the mainnet beta package (tauri.mainnet-beta.conf.json, profile.rs).
pub const MAINNET_BETA_ID: &str = "tech.mindlink.bitsov.mainnetbeta";

/// What the build process says about real bitcoin.
#[derive(Clone, Copy, Debug)]
pub struct MainnetInputs<'a> {
    /// BITSOV_BUILD_NETWORK.
    pub network: Option<&'a str>,
    /// The `mainnet-beta` feature.
    pub feature: bool,
    /// The identifier the package is built with; `None`: not built by the packaging tool.
    pub identifier: Option<&'a str>,
    pub release: bool,
    pub phone: bool,
    /// VITE_BETA_SPEND_LIMITS=1: the test-money limits.
    pub test_limits: bool,
    /// VITE_BETA_FUNDING_CAP_SATS as this build process sees it: the host reads its ceiling from it.
    pub funding_cap: Option<&'a str>,
}

/// Whether this is the mainnet beta. The network flag, the feature and the
/// identifier must all say so, or none of them: any mix stops the build, so a
/// package for test money can never be made from the mainnet profile, nor the
/// mainnet one from a test or unset network flag.
pub fn mainnet_beta_build(i: MainnetInputs<'_>) -> Result<bool, String> {
    if i.network == Some("bitcoin") {
        return Err("BITSOV_BUILD_NETWORK=bitcoin is not a build. The mainnet beta names it BITSOV_BUILD_NETWORK=mainnet.".into());
    }
    let network = i.network == Some("mainnet");
    if i.feature && !network {
        return Err(format!(
            "The `mainnet-beta` feature needs BITSOV_BUILD_NETWORK=mainnet, not {}. A build for test money never has it.",
            i.network.filter(|n| !n.is_empty()).unwrap_or("an unset network"),
        ));
    }
    if network && !i.feature {
        return Err("BITSOV_BUILD_NETWORK=mainnet needs the `mainnet-beta` feature. Every other build is for test money.".into());
    }
    match i.identifier {
        Some(id) if (id == MAINNET_BETA_ID) != i.feature => return Err(format!(
            "The identifier {id} does not belong to this build. {MAINNET_BETA_ID} and the `mainnet-beta` feature go together, or neither.")),
        None if i.feature && i.release => return Err(format!(
            "A mainnet beta release is made by scripts/package-mac.sh --mainnet-beta, with the identifier {MAINNET_BETA_ID}.")),
        _ => {}
    }
    if !i.feature { return Ok(false); }
    if i.phone { return Err("The mainnet beta is for the Mac only, never a phone.".into()); }
    if i.test_limits {
        return Err("VITE_BETA_SPEND_LIMITS=1 is for test money. The mainnet beta has its own limits (src-tauri/src/mainnet_limits.rs).".into());
    }
    // The page's build stops without a ceiling (vite.config.ts). The host reads the same setting
    // when it is compiled: a release whose compile does not see it would hold no deposit to it.
    if i.release && !ceiling_named(i.funding_cap) {
        return Err("A mainnet beta release needs VITE_BETA_FUNDING_CAP_SATS where the host is compiled: the most a box may hold, a whole number of sats above zero with at most fifteen digits. Without it the host holds no deposit to the ceiling.".into());
    }
    Ok(true)
}

/// Whether the setting names a ceiling as the host reads it (funding_cap.rs `parse`): digits only,
/// no leading zero, at most fifteen, spaces around it left out.
fn ceiling_named(raw: Option<&str>) -> bool {
    let digits = raw.unwrap_or("").trim_matches(|c: char| c.is_ascii_whitespace());
    !digits.is_empty() && digits.len() <= 15 && !digits.starts_with('0') && digits.bytes().all(|b| b.is_ascii_digit())
}

/// The host's starter balance switch: `Some(true)` on, `Some(false)` off,
/// `None` when the build asks for it without a test network (build.rs stops
/// the build with the same words as vite.config.ts).
pub fn starter_balance_build(network: Option<&str>, flag: Option<&str>) -> Option<bool> {
    if test_network_build(network) {
        return Some(flag != Some("0"));
    }
    if flag == Some("1") {
        return None;
    }
    Some(false)
}

/// The starter hub a test-network build gives every box it creates: the hub's
/// mesh node id and mesh address (the box whitelists it), and its Lightning key
/// and address (the box's liquidity provider). The values are build inputs, so
/// no hub identity is committed to the source.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StarterHub {
    pub node_id: String,
    pub addr: String,
    pub ln_pubkey: String,
    pub ln_addr: String,
}

/// The build inputs that name the starter hub, in the order of `StarterHub`'s fields.
pub const STARTER_HUB_ENV: [&str; 4] = [
    "BITSOV_STARTER_HUB_NODE_ID",
    "BITSOV_STARTER_HUB_ADDR",
    "BITSOV_STARTER_HUB_LN_PUBKEY",
    "BITSOV_STARTER_HUB_LN_ADDR",
];

fn hex_of_len(value: &str, len: usize) -> bool {
    value.len() == len && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// A compressed secp256k1 public key: 66 lowercase hex characters that decode to a point on
/// the curve. Shape alone is not enough: an off-curve key would give the box a liquidity
/// provider it can never connect to.
fn lightning_key(value: &str) -> bool {
    if !(hex_of_len(value, 66) && (value.starts_with("02") || value.starts_with("03"))) {
        return false;
    }
    let bytes: Vec<u8> = (0..value.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&value[i..i + 2], 16).unwrap_or_default())
        .collect();
    secp256k1::PublicKey::from_slice(&bytes).is_ok()
}

/// `host:port` with a non-empty host and a port from 1 to 65535.
fn host_port(value: &str) -> bool {
    match value.rsplit_once(':') {
        Some((host, port)) => {
            !host.is_empty()
                && !value.chars().any(char::is_whitespace)
                && port.parse::<u16>().is_ok_and(|p| p != 0)
        }
        None => false,
    }
}

/// The starter hub of this build. `Ok(None)`: the starter balance is off and no
/// hub is named. A build whose starter balance is on must name a valid hub, and
/// a hub may only be named in a test-network build with the starter balance on:
/// anything else stops the build rather than turning the starter off unseen.
pub fn starter_hub_build(
    network: Option<&str>,
    starter_on: bool,
    values: [Option<&str>; 4],
) -> Result<Option<StarterHub>, String> {
    let values = values.map(|v| v.filter(|v| !v.is_empty()));
    let missing: Vec<&str> = STARTER_HUB_ENV
        .iter()
        .zip(values.iter())
        .filter(|(_, v)| v.is_none())
        .map(|(name, _)| *name)
        .collect();
    if missing.len() == STARTER_HUB_ENV.len() {
        return if starter_on {
            Err(format!(
                "The starter balance is on in this build, but no starter hub is named. Set {}, or build with VITE_STARTER_BALANCE=0.",
                STARTER_HUB_ENV.join(", ")
            ))
        } else {
            Ok(None)
        };
    }
    if !test_network_build(network) {
        return Err("A starter hub needs BITSOV_BUILD_NETWORK=signet or regtest. A build for any other network has no starter hub.".into());
    }
    if !starter_on {
        return Err("A starter hub is named, but the starter balance is off (VITE_STARTER_BALANCE=0). Name no hub, or turn the starter balance on.".into());
    }
    if !missing.is_empty() {
        return Err(format!("The starter hub is incomplete: {} not set.", missing.join(", ")));
    }
    let [node_id, addr, ln_pubkey, ln_addr] = values.map(|v| v.unwrap_or_default().to_string());
    if !hex_of_len(&node_id, 64) {
        return Err("BITSOV_STARTER_HUB_NODE_ID must be the hub's mesh node id: 64 lowercase hex characters.".into());
    }
    if addr.parse::<std::net::SocketAddr>().is_err() {
        return Err("BITSOV_STARTER_HUB_ADDR must be the hub's mesh address as ip:port.".into());
    }
    if !lightning_key(&ln_pubkey) {
        return Err("BITSOV_STARTER_HUB_LN_PUBKEY must be the hub's Lightning key: a compressed secp256k1 point as 66 lowercase hex characters.".into());
    }
    if !host_port(&ln_addr) {
        return Err("BITSOV_STARTER_HUB_LN_ADDR must be the hub's Lightning address as host:port.".into());
    }
    Ok(Some(StarterHub { node_id, addr, ln_pubkey, ln_addr }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const HUB: [Option<&str>; 4] = [
        Some("1111111111111111111111111111111111111111111111111111111111111111"),
        Some("192.0.2.10:9736"),
        // The curve's generator: a valid compressed key.
        Some("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"),
        Some("hub.example:9735"),
    ];

    fn mainnet() -> MainnetInputs<'static> {
        MainnetInputs { network: Some("mainnet"), feature: true, identifier: Some(MAINNET_BETA_ID), release: true, phone: false, test_limits: false,
            funding_cap: Some("50000") }
    }

    /// The page's build stops without a ceiling (vite.config.ts). The host reads the same setting
    /// when it is compiled, from the process that compiles it: a release whose compile did not see
    /// it would hold no deposit to the ceiling and say nothing. Such a build stops.
    #[test]
    fn a_mainnet_beta_release_needs_a_ceiling_the_host_can_read() {
        for cap in [None, Some(""), Some("  "), Some("0"), Some("050"), Some("50k"), Some("-1"), Some("5.0"), Some("1000000000000000")] {
            assert_eq!(crate::funding_cap::parse(cap), None, "{cap:?}: the host reads no ceiling from it");
            let error = mainnet_beta_build(MainnetInputs { funding_cap: cap, ..mainnet() }).expect_err("a release without a ceiling stops");
            assert!(error.contains("VITE_BETA_FUNDING_CAP_SATS"), "{cap:?}: {error}");
            // A build that is no release (the tests of the profile) is not held to it.
            assert_eq!(mainnet_beta_build(MainnetInputs { funding_cap: cap, identifier: None, release: false, ..mainnet() }), Ok(true), "{cap:?}");
        }
        for cap in ["1", "50000", " 50000\n", "999999999999999"] {
            assert!(crate::funding_cap::parse(Some(cap)).is_some(), "{cap:?}");
            assert_eq!(mainnet_beta_build(MainnetInputs { funding_cap: Some(cap), ..mainnet() }), Ok(true), "{cap:?}");
        }
        // Every other build names none and is not asked for one.
        let test = MainnetInputs { network: Some("signet"), feature: false, identifier: None, funding_cap: None, ..mainnet() };
        assert_eq!(mainnet_beta_build(test), Ok(false));
    }

    #[test]
    fn the_mainnet_beta_needs_all_three_to_say_so() {
        assert_eq!(mainnet_beta_build(mainnet()), Ok(true));
        assert_eq!(mainnet_beta_build(MainnetInputs { identifier: None, release: false, ..mainnet() }), Ok(true), "tests of the profile");
        for network in [None, Some(""), Some("signet"), Some("regtest"), Some("testnet"), Some("Mainnet"), Some("mainnet "), Some("bitcoin")] {
            for identifier in [None, Some(MAINNET_BETA_ID)] {
                for release in [false, true] {
                    let error = mainnet_beta_build(MainnetInputs { network, identifier, release, ..mainnet() }).unwrap_err();
                    assert!(error.contains("BITSOV_BUILD_NETWORK=mainnet"), "{network:?}: {error}");
                }
            }
        }
        for identifier in ["tech.mindlink.bitsov", "tech.mindlink.bitsov.beta", "tech.mindlink.bitsov.remotetest", "tech.mindlink.bitsov.mainnetbeta.x", ""] {
            let error = mainnet_beta_build(MainnetInputs { identifier: Some(identifier), ..mainnet() }).unwrap_err();
            assert!(error.contains("go together"), "{identifier}: {error}");
        }
        assert!(mainnet_beta_build(MainnetInputs { identifier: None, ..mainnet() }).unwrap_err().contains("package-mac.sh"));
        assert!(mainnet_beta_build(MainnetInputs { phone: true, ..mainnet() }).unwrap_err().contains("never a phone"));
        assert!(mainnet_beta_build(MainnetInputs { test_limits: true, ..mainnet() }).unwrap_err().contains("for test money"));
    }

    #[test]
    fn a_test_money_build_can_never_be_made_from_the_mainnet_profile() {
        let test = MainnetInputs { network: Some("signet"), feature: false, identifier: Some("tech.mindlink.bitsov.beta"), test_limits: true, ..mainnet() };
        for network in [None, Some(""), Some("signet"), Some("regtest")] {
            for identifier in [None, Some("tech.mindlink.bitsov"), Some("tech.mindlink.bitsov.beta"), Some("tech.mindlink.bitsov.remotetest")] {
                for phone in [false, true] {
                    assert_eq!(mainnet_beta_build(MainnetInputs { network, identifier, phone, ..test }), Ok(false), "{network:?} {identifier:?}");
                }
            }
            assert!(mainnet_beta_build(MainnetInputs { network, identifier: Some(MAINNET_BETA_ID), ..test }).unwrap_err().contains("go together"));
            assert!(mainnet_beta_build(MainnetInputs { network, feature: true, ..test }).is_err());
        }
        for network in ["mainnet", "bitcoin"] {
            assert!(mainnet_beta_build(MainnetInputs { network: Some(network), ..test }).is_err(), "{network}");
        }
    }

    #[test]
    fn the_package_config_names_the_same_identifier_and_no_node() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.mainnet-beta.conf.json")).unwrap();
        assert_eq!(config["identifier"], MAINNET_BETA_ID);
        assert_eq!(config["bundle"]["externalBin"], serde_json::json!([]));
        assert_eq!(MAINNET_BETA_ID, crate::profile::MAINNET_BETA_IDENTIFIER);
        for word in ["test", "signet"] {
            assert!(!config.to_string().to_lowercase().contains(word), "{word}");
        }
        let build = include_str!("../build.rs");
        assert!(build.contains("mainnet_beta_build(MainnetInputs {"), "build.rs asks this file");
    }

    #[test]
    fn a_test_network_build_with_the_starter_on_names_its_hub() {
        for network in ["signet", "regtest"] {
            let hub = starter_hub_build(Some(network), true, HUB).unwrap().unwrap();
            assert_eq!(hub.node_id, HUB[0].unwrap());
            assert_eq!(hub.addr, HUB[1].unwrap());
            assert_eq!(hub.ln_pubkey, HUB[2].unwrap());
            assert_eq!(hub.ln_addr, HUB[3].unwrap());
        }
    }

    #[test]
    fn the_starter_on_without_a_hub_stops_the_build() {
        for empty in [[None; 4], [Some(""); 4]] {
            let error = starter_hub_build(Some("signet"), true, empty).unwrap_err();
            assert!(error.contains("no starter hub is named"), "{error}");
        }
    }

    #[test]
    fn no_hub_and_the_starter_off_is_a_build_without_a_hub() {
        for network in [None, Some("mainnet"), Some("signet"), Some("regtest")] {
            assert_eq!(starter_hub_build(network, false, [None; 4]), Ok(None), "{network:?}");
        }
    }

    #[test]
    fn a_hub_outside_a_test_network_build_stops_the_build() {
        for network in [None, Some(""), Some("mainnet"), Some("bitcoin"), Some("testnet"), Some("Signet")] {
            for starter_on in [false, true] {
                let error = starter_hub_build(network, starter_on, HUB).unwrap_err();
                assert!(error.contains("needs BITSOV_BUILD_NETWORK"), "{network:?}: {error}");
            }
        }
    }

    #[test]
    fn a_hub_with_the_starter_off_stops_the_build() {
        let error = starter_hub_build(Some("signet"), false, HUB).unwrap_err();
        assert!(error.contains("the starter balance is off"), "{error}");
    }

    #[test]
    fn an_incomplete_hub_names_what_is_missing() {
        for gap in 0..4 {
            let mut values = HUB;
            values[gap] = None;
            let error = starter_hub_build(Some("signet"), true, values).unwrap_err();
            assert!(error.contains(STARTER_HUB_ENV[gap]), "{error}");
            assert!(error.contains("incomplete"), "{error}");
        }
    }

    #[test]
    fn a_malformed_hub_value_stops_the_build() {
        let bad: [(usize, &str); 13] = [
            (0, "11"),
            (0, "ABABABABABABABABABABABABABABABABABABABABABABABABABABABABABABABAB"),
            (0, "gggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggg"),
            (1, "hub.example:9736"),
            (1, "192.0.2.10"),
            (2, "041111111111111111111111111111111111111111111111111111111111111111"),
            (2, "0211"),
            // Correctly shaped, but x = 5 is not on the curve.
            (2, "020000000000000000000000000000000000000000000000000000000000000005"),
            (2, "1111111111111111111111111111111111111111111111111111111111111111"),
            (3, "hub.example"),
            (3, ":9735"),
            (3, "hub.example:0"),
            (3, "hub example:9735"),
        ];
        for (index, value) in bad {
            let mut values = HUB;
            values[index] = Some(value);
            let error = starter_hub_build(Some("signet"), true, values).unwrap_err();
            assert!(error.contains(STARTER_HUB_ENV[index]), "{value}: {error}");
        }
    }

    #[test]
    fn a_build_without_a_test_network_has_the_starter_off() {
        for network in [None, Some(""), Some("mainnet"), Some("bitcoin"), Some("testnet"), Some("Signet")] {
            for flag in [None, Some(""), Some("0"), Some("true")] {
                assert_eq!(starter_balance_build(network, flag), Some(false), "{network:?} {flag:?}");
            }
        }
    }

    #[test]
    fn asking_for_the_starter_without_a_test_network_stops_the_build() {
        for network in [None, Some("mainnet"), Some("testnet")] {
            assert_eq!(starter_balance_build(network, Some("1")), None, "{network:?}");
        }
    }

    #[test]
    fn a_test_network_build_has_the_starter_on_unless_turned_off() {
        for network in ["signet", "regtest"] {
            assert_eq!(starter_balance_build(Some(network), None), Some(true));
            assert_eq!(starter_balance_build(Some(network), Some("1")), Some(true));
            assert_eq!(starter_balance_build(Some(network), Some("0")), Some(false));
        }
    }
}
