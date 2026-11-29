// iOS: hand a web link to the system browser. Only http and https links are
// passed on; the main window refuses to open any of them itself.
import UIKit

@_cdecl("bitsov_open_external")
func bitsovOpenExternal(_ bytes: UnsafePointer<UInt8>?, _ length: Int) {
    guard let bytes, (1...8192).contains(length) else { return }
    let text = String(decoding: UnsafeBufferPointer(start: bytes, count: length), as: UTF8.self)
    guard let url = URL(string: text), let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return }
    DispatchQueue.main.async { UIApplication.shared.open(url) }
}
