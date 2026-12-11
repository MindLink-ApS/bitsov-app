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
