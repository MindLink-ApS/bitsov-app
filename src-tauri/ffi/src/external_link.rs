//! iOS: open a web link in the system browser through the Swift bridge.
extern "C" {
    fn bitsov_open_external(bytes: *const u8, length: usize);
}

/// Open `url` in the system browser. Swift passes on only `http` and `https`
/// links and ignores anything longer than 8 KiB.
pub fn open(url: &str) {
    // SAFETY: Swift reads `length` bytes from `bytes` during the call and
    // copies them into its own string before returning; nothing escapes.
    unsafe { bitsov_open_external(url.as_ptr(), url.len()) }
}
