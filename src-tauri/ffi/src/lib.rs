//! Safe wrappers around the desktop native interfaces used by `bitsov-app`.

#![deny(unsafe_op_in_unsafe_fn)]

pub mod device_key;
/// Owner-only storage rules shared by the Windows private-file layer.
pub mod private_policy;
/// Verified-handle private files on Windows (protected descriptors, no inheritance).
#[cfg(windows)]
pub mod win_private;
/// Current-user DPAPI for the Windows at-rest sealer.
#[cfg(windows)]
pub mod dpapi;

/// Platform-neutral so every target can classify the Apple bridge's result.
pub mod keychain_status {
    /// The Swift bridge's status when the device has no passcode: user-presence
    /// Keychain items (and Face ID / Touch ID) are then unavailable.
    pub const PASSCODE_NOT_SET: i32 = -77_001;
    /// Fixed host text for that state; the app maps it to its own error kind.
    pub const PASSCODE_REQUIRED: &str = "This device has no passcode, so Face ID and protected storage are off. Turn on a passcode in Settings, then try again.";
    /// Fixed host text for a Mac without a Secure Enclave. Permanent: the
    /// app maps it to its own error kind and never suggests a retry.
    pub const NO_SECURE_ENCLAVE: &str = "This Mac has no Secure Enclave, so BitSov cannot store its pairing key safely. Nothing was saved.";
}
#[cfg(any(target_os = "ios", all(target_os = "macos", not(feature = "mobile"))))]
pub mod client_keychain;
#[cfg(target_os = "ios")]
pub mod pairing_link;
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub mod home_keychain;
#[cfg(target_os = "macos")]
pub mod model_launch;
/// The language macOS draws its own sheets in.
#[cfg(target_os = "macos")]
pub mod system_language;
#[cfg(target_os = "macos")]
pub mod owner_password;
#[cfg(any(target_os = "ios", all(target_os = "macos", not(feature = "mobile"))))]
pub mod pairing_sealer;

/// Which process a pid is, and asking exactly that one to end.
#[cfg(unix)]
pub mod process;

#[cfg(unix)]
pub fn effective_uid() -> u32 {
    // SAFETY: getuid takes no arguments and has no failure case.
    unsafe { libc::getuid() as u32 }
}

/// IPv4 addresses of the point-to-point interfaces that are up, from the operating
/// system's own list. A private network such as Tailscale is one of these; Wi-Fi and
/// Ethernet are not. Nothing is sent and no program is run.
#[cfg(all(unix, not(any(target_os = "ios", target_os = "android"))))]
pub fn point_to_point_ipv4() -> std::io::Result<Vec<std::net::Ipv4Addr>> {
    let mut list: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: an out-pointer to a local; on success the list is ours to free below.
    if unsafe { libc::getifaddrs(&mut list) } == -1 {
        return Err(std::io::Error::last_os_error());
    }
    let wanted = (libc::IFF_UP | libc::IFF_RUNNING | libc::IFF_POINTOPOINT) as libc::c_uint;
    let mut found = Vec::new();
    let mut next = list;
    while !next.is_null() {
        // SAFETY: a non-null entry of the list getifaddrs returned, not freed yet.
        let entry = unsafe { &*next };
        next = entry.ifa_next;
        if entry.ifa_addr.is_null() || entry.ifa_flags & wanted != wanted {
            continue;
        }
        // SAFETY: ifa_addr is non-null and every socket address starts with its family.
        if i32::from(unsafe { (*entry.ifa_addr).sa_family }) != libc::AF_INET {
            continue;
        }
        // SAFETY: an AF_INET address is a sockaddr_in; read without assuming alignment.
        let addr = unsafe { std::ptr::read_unaligned(entry.ifa_addr.cast::<libc::sockaddr_in>()) };
        found.push(std::net::Ipv4Addr::from(u32::from_be(addr.sin_addr.s_addr)));
    }
    // SAFETY: the list from the successful call above, freed once; no reference into it is left.
    unsafe { libc::freeifaddrs(list) };
    Ok(found)
}

#[cfg(all(test, unix, not(any(target_os = "ios", target_os = "android"))))]
mod interface_tests {
    /// The machine's own addresses are never printed: only loopback, which every
    /// computer has and which is not a point-to-point interface, is checked for.
    #[test]
    fn the_interface_list_reads_and_leaves_loopback_out() {
        let found = super::point_to_point_ipv4().expect("interface list");
        assert!(!found.iter().any(|ip| ip.is_loopback() || ip.is_unspecified()));
    }
}

/// The full name on the account this app runs under, as System Settings shows it.
#[cfg(target_os = "macos")]
pub fn account_full_name() -> Option<String> {
    // SAFETY: passwd is a plain C struct of integers and pointers; all zero is a valid value of it.
    let mut entry: libc::passwd = unsafe { std::mem::zeroed() };
    let mut found: *mut libc::passwd = std::ptr::null_mut();
    let mut buffer = vec![0 as libc::c_char; 16 * 1024];
    // SAFETY: out-pointers to locals and a buffer with its own length, all alive for the call.
    let status = unsafe { libc::getpwuid_r(libc::getuid(), &mut entry, buffer.as_mut_ptr(), buffer.len(), &mut found) };
    if status != 0 || found.is_null() || entry.pw_gecos.is_null() {
        return None;
    }
    // SAFETY: on success pw_gecos points to a NUL-terminated string inside `buffer`, still alive here.
    let name = unsafe { std::ffi::CStr::from_ptr(entry.pw_gecos) }.to_str().ok()?.trim().to_owned();
    (!name.is_empty()).then_some(name)
}

/// The user id of the process at the other end of a connected Unix socket
/// (macOS `getpeereid`). The MCP endpoint refuses any peer but this user.
#[cfg(target_os = "macos")]
pub fn peer_uid(socket: &std::os::unix::net::UnixStream) -> std::io::Result<u32> {
    use std::os::fd::AsRawFd;
    let mut uid: libc::uid_t = 0;
    let mut gid: libc::gid_t = 0;
    // SAFETY: a valid connected socket descriptor owned by `socket` for the
    // call, and two out-pointers to locals; nothing is retained.
    if unsafe { libc::getpeereid(socket.as_raw_fd(), &mut uid, &mut gid) } == -1 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(uid as u32)
}

#[cfg(target_os = "ios")]
pub mod phone_recovery;

#[cfg(target_os = "ios")]
pub mod call_audio;

#[cfg(target_os = "ios")]
pub mod file_protection;

/// The app-switcher cover over the app's windows while it is not active.
#[cfg(target_os = "ios")]
pub mod privacy_cover;

/// Web links handed to the system browser.
#[cfg(target_os = "ios")]
pub mod external_link;

/// Latency-critical activity while a call is live. The Swift bridge is built
/// only on a macOS desktop build.
#[cfg(all(target_os = "macos", not(feature = "mobile")))]
pub mod call_activity;
