//! iOS app-switcher cover: a thin wrapper around the statically linked Swift
//! bridge, which covers the app's windows while it is not active.
extern "C" {
    fn bitsov_privacy_cover_install();
}

/// Call once, before the app's event loop starts; a second call does nothing.
pub fn install() {
    // SAFETY: no arguments or retained memory. Swift only registers two
    // notification observers, which run on the main queue.
    unsafe { bitsov_privacy_cover_install() }
}
