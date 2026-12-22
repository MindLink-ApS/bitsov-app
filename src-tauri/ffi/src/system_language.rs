//! The language this Mac speaks: the first of the user's preferred languages, from macOS
//! itself. System sheets are drawn in it, so a reason line shown on one should be too.

use std::ffi::{c_char, c_void, CStr};

const UTF8: u32 = 0x0800_0100;

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFLocaleCopyPreferredLanguages() -> *const c_void;
    fn CFArrayGetCount(array: *const c_void) -> isize;
    fn CFArrayGetValueAtIndex(array: *const c_void, index: isize) -> *const c_void;
    fn CFStringGetCString(string: *const c_void, buffer: *mut c_char, size: isize, encoding: u32) -> u8;
    fn CFRelease(value: *const c_void);
}

/// For example `da-DK` or `en`; `None` when macOS names none.
pub fn first() -> Option<String> {
    let mut buffer = [0 as c_char; 64];
    // SAFETY: the copied array is owned here and released once, after its last use. Its first
    // element is a CFString borrowed from it, read into a live buffer of the given size.
    let read = unsafe {
        let languages = CFLocaleCopyPreferredLanguages();
        if languages.is_null() {
            return None;
        }
        let read = CFArrayGetCount(languages) > 0
            && CFStringGetCString(CFArrayGetValueAtIndex(languages, 0), buffer.as_mut_ptr(), buffer.len() as isize, UTF8) != 0;
        CFRelease(languages);
        read
    };
    if !read {
        return None;
    }
    // SAFETY: a successful CFStringGetCString ends the buffer with a NUL.
    unsafe { CStr::from_ptr(buffer.as_ptr()) }.to_str().ok().map(str::to_owned)
}

#[cfg(test)]
mod tests {
    #[test]
    fn macos_names_a_language_tag() {
        let tag = super::first().expect("macOS always has a preferred language");
        assert!(!tag.is_empty() && tag.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'), "{tag}");
    }
}
