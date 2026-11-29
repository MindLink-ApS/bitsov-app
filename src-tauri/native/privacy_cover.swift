// iOS: a plain cover over the app's windows while it is not active, so the
// system's app-switcher snapshot shows no balance, contact or call. Removed
// when the app is active again. No logging, no state beyond the cover views.
import Foundation

/// Run `cover` for each of `coverOn` and `uncover` for each of `uncoverOn`,
/// on the posting thread before `post` returns (`queue: nil`): UIKit takes the
/// snapshot in the same main-thread turn as it posts the notice, so a block
/// queued for later would miss it. A notice posted off the main thread is
/// handed to main instead, as UIKit may be used only there.
func installPrivacyCover(
    center: NotificationCenter,
    coverOn: [Notification.Name],
    uncoverOn: [Notification.Name],
    cover: @escaping () -> Void,
    uncover: @escaping () -> Void
) -> [NSObjectProtocol] {
    func onMain(_ work: @escaping () -> Void) -> (Notification) -> Void {
        { _ in if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) } }
    }
    return coverOn.map { center.addObserver(forName: $0, object: nil, queue: nil, using: onMain(cover)) }
        + uncoverOn.map { center.addObserver(forName: $0, object: nil, queue: nil, using: onMain(uncover)) }
}

#if os(iOS)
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
            // In the window's laid-out hierarchy before the notice returns.
            window.layoutIfNeeded()
            covers.append(cover)
        }
    }
}

private func uncoverWindows() {
    for cover in covers { cover.removeFromSuperview() }
    covers.removeAll()
}

/// Install once, before the app's event loop starts. The cover goes on at
/// `willResignActive`, and again at `didEnterBackground` if it is not on yet.
@_cdecl("bitsov_privacy_cover_install")
func bitsovPrivacyCoverInstall() {
    guard coverObservers.isEmpty else { return }
    coverObservers = installPrivacyCover(
        center: .default,
        coverOn: [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification],
        uncoverOn: [UIApplication.didBecomeActiveNotification],
        cover: coverWindows,
        uncover: uncoverWindows
    )
}
#endif
