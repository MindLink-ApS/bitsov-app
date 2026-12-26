//! Immutable policy selected from Tauri's bundled identifier before host startup.
use std::sync::OnceLock;

const REMOTE_TEST_IDENTIFIER: &str = "tech.mindlink.bitsov.remotetest";
const BETA_IDENTIFIER: &str = "tech.mindlink.bitsov.beta";
/// The Mac mainnet beta. Mainnet-only only in a `mainnet-beta` build; see [`Profile`].
pub(crate) const MAINNET_BETA_IDENTIFIER: &str = "tech.mindlink.bitsov.mainnetbeta";
/// The non-default `mainnet-beta` feature.
pub(crate) const MAINNET_BETA_BUILD: bool = cfg!(feature = "mainnet-beta");
/// Phone builds are test-network only until a mainnet decision exists.
const MOBILE_BUILD: bool = cfg!(any(target_os = "ios", target_os = "android"));
#[cfg(any(target_os = "ios", target_os = "android"))]
const _: () = assert!(MOBILE_BUILD, "phone targets must select the phone policy");
static PROFILE: OnceLock<Profile> = OnceLock::new();

#[cfg(test)]
thread_local! {
    static TEST_PHONE_BUILD: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// The kind of build the production profile is selected for. Host tests may
/// stand in for a phone build to check the production wiring.
fn phone_build() -> bool {
    #[cfg(test)]
    if TEST_PHONE_BUILD.with(std::cell::Cell::get) { return true; }
    MOBILE_BUILD
}

/// Run `f` as if this were a phone build (host tests only).
#[cfg(test)]
pub(crate) fn as_phone_build<T>(f: impl FnOnce() -> T) -> T {
    struct Restore;
    impl Drop for Restore {
        fn drop(&mut self) { TEST_PHONE_BUILD.with(|cell| cell.set(false)); }
    }
    TEST_PHONE_BUILD.with(|cell| cell.set(true));
    let _restore = Restore;
    f()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct AppProfile {
    remote_only: bool,
    signet_only: bool,
    beta_storage: bool,
}

/// Test-network policy for an identifier on this kind of build. Phone builds
/// share the product identifier, so the platform decides for them. A debug
/// `regtest-test` build restricts every profile: it accepts signet and regtest
/// only and refuses mainnet everywhere.
pub(crate) fn signet_only_for(identifier: &str, mobile: bool) -> bool {
    crate::network_policy::REGTEST_TEST_BUILD || mobile || matches!(identifier, BETA_IDENTIFIER | REMOTE_TEST_IDENTIFIER)
}

impl AppProfile {
    pub(crate) fn for_identifier(identifier: &str) -> Self {
        Self::for_platform(identifier, phone_build())
    }

    pub(crate) fn for_platform(identifier: &str, mobile: bool) -> Self {
        Self {
            remote_only: identifier == REMOTE_TEST_IDENTIFIER,
            signet_only: signet_only_for(identifier, mobile),
            // Storage names follow the identifier only, so existing installs
            // keep their keychain items whatever the network policy is.
            beta_storage: identifier == BETA_IDENTIFIER,
        }
    }

    pub(crate) fn remote_only(self) -> bool {
        self.remote_only
    }

    pub(crate) fn signet_only(self) -> bool {
        self.signet_only
    }

    #[cfg(any(test, target_os = "ios", all(target_os = "macos", not(feature = "mobile"))))]
    pub(crate) fn keychain_service(self, service: &str) -> String {
        if self.remote_only {
            format!("{REMOTE_TEST_IDENTIFIER}.{service}")
        } else if self.beta_storage {
            format!("{BETA_IDENTIFIER}.{service}")
        } else {
            service.to_owned()
        }
    }
}

/// The mainnet beta layer over [`AppProfile`], which stays the signet policy of
/// every other profile. Mainnet-only needs BOTH the `mainnet-beta` feature and
/// [`MAINNET_BETA_IDENTIFIER`] on a desktop build; either alone, or a phone or
/// `regtest-test` build, is signet-only. The feature restricts every other
/// identifier to signet, so it never opens another profile to mainnet.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Profile {
    base: AppProfile,
    mainnet_identifier: bool,
    mainnet_beta_build: bool,
}

impl From<AppProfile> for Profile {
    fn from(base: AppProfile) -> Self {
        Self { base, mainnet_identifier: false, mainnet_beta_build: MAINNET_BETA_BUILD }
    }
}

impl Profile {
    /// The production profile for the bundled identifier.
    pub(crate) fn of(identifier: &str) -> Self {
        Self::layer(AppProfile::for_identifier(identifier), identifier, MAINNET_BETA_BUILD)
    }

    /// Any identifier, platform and feature switch.
    #[cfg(test)]
    pub(crate) fn for_build(identifier: &str, mobile: bool, mainnet_beta_build: bool) -> Self {
        Self::layer(AppProfile::for_platform(identifier, mobile), identifier, mainnet_beta_build)
    }

    fn layer(base: AppProfile, identifier: &str, mainnet_beta_build: bool) -> Self {
        Self { base, mainnet_identifier: identifier == MAINNET_BETA_IDENTIFIER, mainnet_beta_build }
    }

    /// The mainnet identifier is remote only with or without the feature: it
    /// never runs a node on this computer.
    pub(crate) fn remote_only(self) -> bool {
        self.base.remote_only() || self.mainnet_identifier
    }

    /// Every credential's network is checked before an ordinary request.
    pub(crate) fn network_restricted(self) -> bool {
        self.base.signet_only() || self.mainnet_beta_build || self.mainnet_identifier
    }

    /// The check expects mainnet and refuses every other network.
    pub(crate) fn mainnet_only(self) -> bool {
        self.mainnet_identifier && self.mainnet_beta_build && !self.base.signet_only()
    }

    #[cfg(test)]
    pub(crate) fn signet_only(self) -> bool {
        self.network_restricted() && !self.mainnet_only()
    }

    #[cfg(any(test, target_os = "ios", all(target_os = "macos", not(feature = "mobile"))))]
    pub(crate) fn keychain_service(self, service: &str) -> String {
        if self.mainnet_identifier {
            format!("{MAINNET_BETA_IDENTIFIER}.{service}")
        } else {
            self.base.keychain_service(service)
        }
    }
}

pub(crate) fn install(identifier: &str) -> Result<(), String> {
    let profile = Profile::of(identifier);
    if *PROFILE.get_or_init(|| profile) != profile {
        return Err("The app storage profile cannot change after startup.".into());
    }
    Ok(())
}

#[cfg(any(target_os = "ios", all(target_os = "macos", not(feature = "mobile"))))]
pub(crate) fn current() -> Result<Profile, String> {
    // Never fall back to production names if a caller runs before setup.
    PROFILE.get().copied().ok_or_else(|| "The app storage profile is not initialized.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_services_use_the_exact_profile_namespace() {
        let service = "bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.seed-password";
        for (identifier, expected) in [
            ("tech.mindlink.bitsov", "bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.seed-password"),
            ("tech.mindlink.bitsov.remotetest", "tech.mindlink.bitsov.remotetest.bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.seed-password"),
            ("tech.mindlink.bitsov.beta", "tech.mindlink.bitsov.beta.bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.seed-password"),
        ] {
            let profile = AppProfile::for_identifier(identifier);
            assert_eq!(profile.keychain_service(service).as_bytes(), expected.as_bytes());
            assert_eq!(profile.keychain_service(&format!("{service}.wrapped-v1")), format!("{expected}.wrapped-v1"));
        }
        for identifier in ["tech.mindlink.bitsov.beta.extra", "TECH.MINDLINK.BITSOV.BETA", "tech.mindlink.bitsov.other"] {
            assert_eq!(AppProfile::for_identifier(identifier).keychain_service(service), service);
        }
    }

    #[test]
    fn phone_builds_are_signet_only_for_every_identifier() {
        for identifier in ["tech.mindlink.bitsov", BETA_IDENTIFIER, REMOTE_TEST_IDENTIFIER, ""] {
            assert!(signet_only_for(identifier, true), "{identifier}");
            assert!(AppProfile::for_platform(identifier, true).signet_only(), "{identifier}");
        }
    }

    #[cfg(all(debug_assertions, feature = "regtest-test"))]
    #[test]
    fn regtest_test_build_restricts_every_profile() {
        for identifier in ["tech.mindlink.bitsov", BETA_IDENTIFIER, REMOTE_TEST_IDENTIFIER, "tech.mindlink.bitsov.dev", ""] {
            for mobile in [false, true] {
                assert!(signet_only_for(identifier, mobile), "{identifier} {mobile}");
                assert!(AppProfile::for_platform(identifier, mobile).signet_only(), "{identifier} {mobile}");
            }
        }
    }

    #[cfg(not(feature = "regtest-test"))]
    #[test]
    fn desktop_signet_policy_is_unchanged() {
        assert!(!signet_only_for("tech.mindlink.bitsov", false));
        assert!(!AppProfile::for_platform("tech.mindlink.bitsov", false).signet_only());
        for identifier in [BETA_IDENTIFIER, REMOTE_TEST_IDENTIFIER] {
            assert!(signet_only_for(identifier, false), "{identifier}");
            assert!(AppProfile::for_platform(identifier, false).signet_only(), "{identifier}");
        }
        for identifier in ["tech.mindlink.bitsov.beta.extra", "TECH.MINDLINK.BITSOV.BETA", "tech.mindlink.bitsov.dev"] {
            assert!(!signet_only_for(identifier, false), "{identifier}");
        }
    }

    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    #[test]
    fn host_builds_use_the_desktop_policy() {
        assert!(!MOBILE_BUILD);
        assert_eq!(AppProfile::for_identifier("tech.mindlink.bitsov"), AppProfile::for_platform("tech.mindlink.bitsov", false));
    }

    #[cfg(any(target_os = "ios", target_os = "android"))]
    #[test]
    fn phone_targets_select_the_phone_policy() {
        assert!(MOBILE_BUILD);
        for identifier in ["tech.mindlink.bitsov", BETA_IDENTIFIER, REMOTE_TEST_IDENTIFIER] {
            assert!(AppProfile::for_identifier(identifier).signet_only(), "{identifier}");
            assert_eq!(AppProfile::for_identifier(identifier), AppProfile::for_platform(identifier, true));
        }
    }

    #[test]
    fn production_profile_follows_the_build_platform() {
        let phone = as_phone_build(|| AppProfile::for_identifier("tech.mindlink.bitsov"));
        assert!(phone.signet_only());
        assert!(!phone.remote_only());
        assert_eq!(phone, AppProfile::for_platform("tech.mindlink.bitsov", true));
        for identifier in [BETA_IDENTIFIER, REMOTE_TEST_IDENTIFIER, "tech.mindlink.bitsov.dev"] {
            assert_eq!(as_phone_build(|| AppProfile::for_identifier(identifier)), AppProfile::for_platform(identifier, true));
        }
        // The stand-in ends with the call.
        assert_eq!(AppProfile::for_identifier("tech.mindlink.bitsov"), AppProfile::for_platform("tech.mindlink.bitsov", MOBILE_BUILD));
    }

    #[test]
    fn phone_policy_keeps_storage_names() {
        let service = "bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.seed-password";
        let profile = AppProfile::for_platform("tech.mindlink.bitsov", true);
        assert!(!profile.remote_only());
        assert_eq!(profile.keychain_service(service).as_bytes(), service.as_bytes());
        assert_eq!(AppProfile::for_platform(BETA_IDENTIFIER, true).keychain_service("s"), format!("{BETA_IDENTIFIER}.s"));
        assert_eq!(AppProfile::for_platform(REMOTE_TEST_IDENTIFIER, true).keychain_service("s"), format!("{REMOTE_TEST_IDENTIFIER}.s"));
    }

    #[test]
    fn production_keychain_services_remain_byte_for_byte_unchanged() {
        for identifier in ["tech.mindlink.bitsov", "tech.mindlink.bitsov.dev", ""] {
            let profile = AppProfile::for_identifier(identifier);
            assert!(!profile.remote_only());
            for service in [
                "tech.mindlink.bitsov.ai-threads.v1",
                "bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.seed-password",
                "bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.seed-password.wrapped-v1",
                "bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.box-transport",
                "bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.unlock-binding",
            ] {
                assert_eq!(profile.keychain_service(service).as_bytes(), service.as_bytes());
            }
        }
    }

    #[test]
    fn only_the_exact_remote_profile_prefixes_keychain_services() {
        let profile = AppProfile::for_identifier("tech.mindlink.bitsov.remotetest");
        assert!(profile.remote_only());
        for (service, expected) in [
            ("tech.mindlink.bitsov.ai-threads.v1",
             "tech.mindlink.bitsov.remotetest.tech.mindlink.bitsov.ai-threads.v1"),
            ("bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.seed-password",
             "tech.mindlink.bitsov.remotetest.bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.seed-password"),
            ("bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.seed-password.wrapped-v1",
             "tech.mindlink.bitsov.remotetest.bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.seed-password.wrapped-v1"),
        ] {
            assert_eq!(profile.keychain_service(service), expected);
            for identifier in ["tech.mindlink.bitsov.remotetest.extra", "TECH.MINDLINK.BITSOV.REMOTETEST"] {
                let other = AppProfile::for_identifier(identifier);
                assert!(!other.remote_only());
                assert_eq!(other.keychain_service(service), service);
            }
        }
    }

    #[cfg(not(feature = "regtest-test"))]
    #[test]
    fn mainnet_only_needs_both_the_feature_and_the_identifier() {
        let profile = Profile::for_build(MAINNET_BETA_IDENTIFIER, false, true);
        assert!(profile.mainnet_only() && !profile.signet_only() && profile.network_restricted() && profile.remote_only());
        // The identifier without the feature: signet only, still remote only.
        let without_feature = Profile::for_build(MAINNET_BETA_IDENTIFIER, false, false);
        assert!(without_feature.signet_only() && !without_feature.mainnet_only() && without_feature.remote_only());
        // The feature with any other identifier: signet only.
        for identifier in ["tech.mindlink.bitsov", BETA_IDENTIFIER, REMOTE_TEST_IDENTIFIER, "tech.mindlink.bitsov.mainnetbeta.extra",
            "TECH.MINDLINK.BITSOV.MAINNETBETA", "tech.mindlink.bitsov.dev", ""] {
            let profile = Profile::for_build(identifier, false, true);
            assert!(profile.signet_only() && !profile.mainnet_only(), "{identifier}");
            assert_eq!(profile.remote_only(), identifier == REMOTE_TEST_IDENTIFIER, "{identifier}");
        }
        // Without the feature every other profile keeps today's policy.
        for identifier in ["tech.mindlink.bitsov", BETA_IDENTIFIER, REMOTE_TEST_IDENTIFIER, "tech.mindlink.bitsov.dev", ""] {
            let profile = Profile::for_build(identifier, false, false);
            let base = AppProfile::for_platform(identifier, false);
            assert_eq!((profile.network_restricted(), profile.signet_only(), profile.mainnet_only(), profile.remote_only()),
                (base.signet_only(), base.signet_only(), false, base.remote_only()), "{identifier}");
        }
    }

    #[test]
    fn phone_builds_never_select_mainnet() {
        for identifier in ["tech.mindlink.bitsov", BETA_IDENTIFIER, REMOTE_TEST_IDENTIFIER, MAINNET_BETA_IDENTIFIER, ""] {
            for feature in [false, true] {
                let profile = Profile::for_build(identifier, true, feature);
                assert!(profile.signet_only() && !profile.mainnet_only(), "{identifier} {feature}");
            }
        }
        assert!(!as_phone_build(|| Profile::of(MAINNET_BETA_IDENTIFIER)).mainnet_only());
    }

    #[cfg(all(debug_assertions, feature = "regtest-test"))]
    #[test]
    fn regtest_test_build_never_selects_mainnet() {
        for feature in [false, true] {
            assert!(Profile::for_build(MAINNET_BETA_IDENTIFIER, false, feature).signet_only());
        }
    }

    #[test]
    fn this_build_selects_mainnet_only_with_the_feature() {
        let profile = Profile::of(MAINNET_BETA_IDENTIFIER);
        assert_eq!(profile.mainnet_only(), MAINNET_BETA_BUILD && !MOBILE_BUILD && !crate::network_policy::REGTEST_TEST_BUILD);
        assert!(profile.network_restricted() && profile.remote_only());
        assert_eq!(profile, Profile::for_build(MAINNET_BETA_IDENTIFIER, MOBILE_BUILD, MAINNET_BETA_BUILD));
        let product = Profile::of("tech.mindlink.bitsov");
        assert!(!product.mainnet_only());
        assert_eq!(product.signet_only(), MAINNET_BETA_BUILD || AppProfile::for_identifier("tech.mindlink.bitsov").signet_only());
        assert_eq!(Profile::from(AppProfile::for_identifier("tech.mindlink.bitsov")), product);
    }

    /// The Mac's Keychain bridge reads the profile out of a password item's name before it wraps
    /// or reads it, and refuses a name it does not know. Every namespace this file gives must be
    /// in the bridge's list and in the bridge's own test.
    #[test]
    fn the_mac_bridge_knows_every_namespace_this_file_gives() {
        let identifiers: Vec<&str> = include_str!("profile.rs").lines()
            .filter_map(|line| line.split_once("_IDENTIFIER: &str = \"")).map(|(_, rest)| rest.split('"').next().unwrap()).collect();
        assert!(identifiers.len() >= 3, "{identifiers:?}");
        let listed = |source: &'static str, starts: &str| source.lines().find(|line| line.trim_start().starts_with(starts)).expect("a list of profiles");
        let bridge = listed(include_str!("../native/device_key.swift"), "let profiles = [");
        let bridge_test = listed(include_str!("../native/tests/password_services.swift"), "let profiles = [");
        let mut namespaces = std::collections::BTreeSet::new();
        for identifier in identifiers {
            for feature in [false, true] {
                let named = Profile::for_build(identifier, false, feature).keychain_service("x");
                let Some(namespace) = named.strip_suffix('x').filter(|n| !n.is_empty()) else { continue };
                assert!(bridge.contains(&format!("\"{namespace}\"")), "the bridge refuses every password saved under {namespace}");
                assert!(bridge_test.contains(&format!("\"{namespace}\"")), "the bridge's test leaves out {namespace}");
                namespaces.insert(namespace.to_owned());
            }
        }
        assert_eq!(namespaces.len(), 3, "{namespaces:?}");
    }

    #[test]
    fn mainnet_beta_storage_has_its_own_namespace() {
        let service = "bitsov.node.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.seed-password";
        for feature in [false, true] {
            let profile = Profile::for_build(MAINNET_BETA_IDENTIFIER, false, feature);
            assert_eq!(profile.keychain_service(service), format!("tech.mindlink.bitsov.mainnetbeta.{service}"));
            // The feature never moves another profile's items.
            for identifier in ["tech.mindlink.bitsov", BETA_IDENTIFIER, REMOTE_TEST_IDENTIFIER, "tech.mindlink.bitsov.mainnetbeta.extra", ""] {
                assert_eq!(Profile::for_build(identifier, false, feature).keychain_service(service),
                    AppProfile::for_platform(identifier, false).keychain_service(service), "{identifier}");
            }
        }
    }
}
