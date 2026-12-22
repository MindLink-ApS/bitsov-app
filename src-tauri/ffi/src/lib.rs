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
