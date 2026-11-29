// iOS: a plain cover over the app's windows while it is not active, so the
// system's app-switcher snapshot shows no balance, contact or call. Removed
// when the app is active again. No logging, no state beyond the cover views.
import UIKit

private var coverObservers: [NSObjectProtocol] = []
private var covers: [UIView] = []

private func coverWindows() {
    guard covers.isEmpty else { return }
    for scene in UIApplication.shared.connectedScenes {
        guard let windowScene = scene as? UIWindowScene else { continue }
        for window in windowScene.windows {
            let cover = UIView(frame: window.bounds)
            cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            cover.backgroundColor = .systemBackground
            window.addSubview(cover)
            covers.append(cover)
        }
    }
}

private func uncoverWindows() {
    for cover in covers { cover.removeFromSuperview() }
    covers.removeAll()
}

/// Install once, before the app's event loop starts. The system takes the
/// snapshot after `willResignActive`, so the cover is in place by then.
@_cdecl("bitsov_privacy_cover_install")
func bitsovPrivacyCoverInstall() {
    guard coverObservers.isEmpty else { return }
    let center = NotificationCenter.default
    coverObservers = [
        center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in coverWindows() },
        center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in uncoverWindows() },
    ]
}
