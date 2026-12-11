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

#[cfg(test)]
mod tests {
    use super::*;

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
