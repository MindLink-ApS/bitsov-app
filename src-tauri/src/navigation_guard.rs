//! The main window stays on the app's own pages. A top-level navigation
//! anywhere else is refused; a web link (`http`, `https`) is handed to the
//! system browser instead, never opened inside the app's window. The assistant
//! window keeps its own, stricter guard (`assistant_document_allowed`).

use tauri::{Manager, Runtime, Url};

/// The main window's label (the window from `tauri.conf.json`).
const MAIN_WINDOW: &str = "main";

/// What the main window does with a navigation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MainNavigation {
    /// One of the app's own pages, or a page of the app's own document.
    Stay,
    /// A web link: refused here, opened in the system browser.
    Browser,
    /// Anything else: refused.
    Refuse,
}

/// The origin the bundled pages are served from on this platform.
fn app_origin(url: &Url) -> bool {
    #[cfg(any(windows, target_os = "android"))]
    {
        matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost") && url.port().is_none()
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none()
    }
}

fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme() && a.host_str() == b.host_str() && a.port_or_known_default() == b.port_or_known_default()
}

/// The decision for one top-level navigation of the main window. `dev` is the
/// development server's address, given only in a debug build.
pub(crate) fn main_navigation(url: &Url, dev: Option<&Url>) -> MainNavigation {
    let own = |url: &Url| app_origin(url) || dev.is_some_and(|dev| same_origin(url, dev));
    match url.scheme() {
        _ if own(url) => MainNavigation::Stay,
        // A blank document, or the app's own blob (a file the app hands the owner).
        "about" => if matches!(url.path(), "blank" | "srcdoc") { MainNavigation::Stay } else { MainNavigation::Refuse },
        "blob" => match Url::parse(url.path()) {
            Ok(inner) if own(&inner) => MainNavigation::Stay,
            _ => MainNavigation::Refuse,
        },
        "http" | "https" if url.host_str().is_some() => MainNavigation::Browser,
        _ => MainNavigation::Refuse,
    }
}

/// Hand a web link to the system browser. Nothing happens where there is no
/// way to do that; the navigation is refused either way.
fn open_in_browser<R: Runtime>(webview: &tauri::Webview<R>, url: &Url) {
    #[cfg(all(desktop, not(feature = "mobile")))]
    {
        use tauri_plugin_shell::ShellExt;
        #[allow(deprecated)]
        let _ = webview.app_handle().shell().open(url.as_str(), None);
    }
    #[cfg(target_os = "ios")]
    {
        let _ = webview;
        bitsov_ffi::external_link::open(url.as_str());
    }
    #[cfg(not(any(all(desktop, not(feature = "mobile")), target_os = "ios")))]
    let _ = (webview, url);
}

/// The plugin that applies [`main_navigation`] to the main window.
pub(crate) fn init<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("main-navigation-guard")
        .on_navigation(|webview, url| {
            if webview.label() != MAIN_WINDOW {
                return true;
            }
            let dev = if cfg!(debug_assertions) { webview.app_handle().config().build.dev_url.clone() } else { None };
            match main_navigation(url, dev.as_ref()) {
                MainNavigation::Stay => true,
                MainNavigation::Browser => {
                    open_in_browser(webview, url);
                    false
                }
                MainNavigation::Refuse => false,
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    /// This platform's bundled page origin.
    fn own(path: &str) -> String {
        if cfg!(any(windows, target_os = "android")) {
            format!("http://tauri.localhost{path}")
        } else {
            format!("tauri://localhost{path}")
        }
    }

    #[test]
    fn the_apps_own_pages_stay() {
        for page in ["/", "/index.html", "/index.html#/calls", "/assistant.html?x=1"] {
            assert_eq!(main_navigation(&url(&own(page)), None), MainNavigation::Stay, "{page}");
        }
        assert_eq!(main_navigation(&url("about:blank"), None), MainNavigation::Stay);
        let blob = format!("blob:{}", own("/2f1c4a3e-0000-4000-8000-000000000000"));
        assert_eq!(main_navigation(&url(&blob), None), MainNavigation::Stay, "a file the app made");
    }

    #[test]
    fn web_links_go_to_the_system_browser() {
        for link in ["https://example.com/", "http://example.com/page?q=1", "https://tauri.localhost.example.com/"] {
            assert_eq!(main_navigation(&url(link), None), MainNavigation::Browser, "{link}");
        }
    }

    #[test]
    fn everything_else_is_refused() {
        for link in [
            "file:///etc/hosts",
            "javascript:alert(1)",
            "data:text/html,<p>x</p>",
            "blob:https://example.com/2f1c4a3e-0000-4000-8000-000000000000",
            "about:config",
            "bitsov://pair/abc",
            "ftp://example.com/",
            "tauri://elsewhere/",
            "tauri://localhost:8080/",
        ] {
            assert_eq!(main_navigation(&url(link), None), MainNavigation::Refuse, "{link}");
        }
    }

    #[test]
    fn the_dev_server_stays_only_when_given() {
        let dev = url("http://localhost:1420");
        let page = url("http://localhost:1420/index.html");
        assert_eq!(main_navigation(&page, Some(&dev)), MainNavigation::Stay);
        // A release build gives no dev server: the same address is a web link like any other.
        assert_eq!(main_navigation(&page, None), MainNavigation::Browser);
        assert_eq!(main_navigation(&url("http://localhost:1421/"), Some(&dev)), MainNavigation::Browser, "another port");
    }

    #[test]
    fn the_other_platforms_origin_is_not_the_apps() {
        let other = if cfg!(any(windows, target_os = "android")) { "tauri://localhost/" } else { "http://tauri.localhost/" };
        assert_ne!(main_navigation(&url(other), None), MainNavigation::Stay);
    }
}
