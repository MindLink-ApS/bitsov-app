# iPhone app-switcher cover and main-window navigation

## App-switcher cover

### Implementation

`native/privacy_cover.swift` is built into the `bitsov-ffi` static Swift bridge
on iOS. The app installs it once, before the event loop starts
(`bitsov_ffi::privacy_cover::install`). The bridge registers its observers
with `queue: nil`, so each runs on the posting thread before the post returns;
a notice posted off the main thread is handed to main, where UIKit runs:

- `UIApplication.willResignActiveNotification`: a plain view in the system
  background colour is added over every window, and
  each window is laid out (`layoutIfNeeded`) before the notice returns. The
  system takes its app-switcher snapshot after this notice, in the same
  main-thread turn, so the snapshot shows the plain cover instead of the screen.
- `UIApplication.didEnterBackgroundNotification`: a second chance; the cover
  goes on here if it is not on yet.
- `UIApplication.didBecomeActiveNotification`: the covers are removed.

"Every window" means the windows of the connected scenes and the application's
own windows (`UIApplication.windows` and the delegate's window), each once. The
app runs the legacy, scene-less lifecycle: no `UIApplicationSceneManifest` is in
`src-tauri/Info.plist`, `src-tauri/Info.ios.plist` or
`src-tauri/gen/apple/bitsov-app_iOS/Info.plist`, and the windowing layer adopts
scenes only when that key is present. So its window belongs to the application,
not to a scene, and a scene-only walk would cover nothing.

The cover is a native view on top of the web view, so it does not depend on the
web view repainting before the snapshot. It takes no input and keeps no state
beyond the views themselves. Screen recording and mirroring while the app is
active are not covered.

### Headless check

`scripts/test-ios-privacy-cover.sh` builds the notice handling on the Mac with a
private notification center (no UIKit) and checks that the cover runs inside
the post on the main thread, for both the resign and the background notice,
that the uncover runs inside its post, and that a notice posted off the main
thread runs later on main, never on the posting thread. It also checks that a window in no scene
is covered, and that a window listed both ways is covered once.

### Manual check (device or simulator)

1. Open BitSov and go to a screen with private content: the balance, a
   contact's messages, or a live call card.
2. Swipe up and hold to open the app switcher. BitSov's card shows a plain
   cover, with no balance, names or messages.
3. Tap BitSov's card. The cover is gone at once and the same screen is back,
   still scrolled where it was.
4. Repeat with Control Center pulled down over BitSov (the app resigns active
   without going to the background). The cover shows while Control Center is
   open and goes when it is closed.
5. Lock the phone with BitSov in front, then unlock. The cover goes as soon
   as BitSov is active again.
6. During a live call, open the app switcher and return. The call stays live
   and its audio does not stop; only the picture is covered.

## Main-window navigation

`src-tauri/src/navigation_guard.rs` adds a plugin that checks every top-level
navigation of the main window:

- the app's own pages (and, in a debug build, the development server) stay;
- a blank page and the app's own `blob:` files stay;
- `http` and `https` links are refused in the window and handed to the system
  browser instead (desktop: the shell opener; iOS: `UIApplication.open`
  through `native/external_link.swift`; Android: refused only, as there is no
  opener there yet);
- everything else (`file:`, `data:`, `javascript:`, other schemes, other
  hosts or ports of the app scheme) is refused.

The assistant window keeps its own guard. Unit tests cover the allowlist
(`cargo test -p bitsov-app --lib navigation_guard`).
