//! Whether this Mac has Tailscale, and whether it is on: what any app can see. The app
//! bundle is there or not, and an interface has an address in the shared range or not.
//! Tailscale's command line is not run, none of its files are read, no request is made.
//!
//! `reach` is the one thing here that touches the network: it opens and closes a
//! connection to a contact's box on such a network, after the box itself has failed to.
//!
//! Opening is for a person's press only: one of two fixed bundle ids, or one fixed page.

use std::{net::{IpAddr, Ipv4Addr, SocketAddr}, path::Path, time::Duration};

/// The App Store app and the one from tailscale.com. Both are named `Tailscale.app`.
const BUNDLE_IDS: [&str; 2] = ["io.tailscale.ipn.macos", "io.tailscale.ipn.macsys"];
const APP: &str = "Tailscale.app";
const DOWNLOAD_PAGE: &str = "https://tailscale.com/download/mac";
/// The system's own opener, by its full path.
const OPENER: &str = "/usr/bin/open";

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TailscaleState {
    /// The app is not on this Mac.
    Missing,
    /// It is here, but there is no address: off, or nobody is signed in. Which one is not seen.
    Off,
    On,
}

/// An address counts also when the app is not found: another way to run it, or another
/// private network of the same kind, reaches a friend just as well.
pub fn state(installed: bool, addresses: &[Ipv4Addr]) -> TailscaleState {
    if addresses.iter().any(|ip| crate::invite_address::shared(*ip)) {
        TailscaleState::On
    } else if installed {
        TailscaleState::Off
    } else {
        TailscaleState::Missing
    }
}

/// The bundle is in one of the folders apps are installed in. Only its presence is asked.
pub fn installed(folders: &[&Path]) -> bool {
    folders.iter().any(|folder| folder.join(APP).is_dir())
}

/// Runs the opener until one of the fixed targets opens.
fn open_first(mut opens: impl FnMut(&[&str]) -> bool, targets: &[&[&str]]) -> Result<(), String> {
    if targets.iter().any(|args| opens(args)) { Ok(()) } else { Err("could not open it".into()) }
}

fn system_open(args: &[&str]) -> bool {
    use std::process::{Command, Stdio};
    Command::new(OPENER).args(args)
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .status().is_ok_and(|status| status.success())
}

pub fn open_app() -> Result<(), String> {
    open_first(system_open, &[&["-b", BUNDLE_IDS[0]], &["-b", BUNDLE_IDS[1]]])
}

pub fn open_download_page() -> Result<(), String> {
    open_first(system_open, &[&[DOWNLOAD_PAGE]])
}

/// Whether anything answers at a contact's address on a private network.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reach {
    /// Something listens there. Nothing was said to it.
    Answers,
    /// Their computer answers, but no box is listening on that port.
    NoBox,
    /// Nothing came back: another network, off, or asleep.
    Silent,
}

/// The address the box holds for a contact, when it is one on a private network.
pub fn private_address(addr: &str) -> Option<SocketAddr> {
    let socket: SocketAddr = addr.parse().ok()?;
    match socket.ip() {
        IpAddr::V4(ip) if crate::invite_address::shared(ip) && socket.port() != 0 => Some(socket),
        _ => None,
    }
}

/// One connection, opened and closed. No byte is sent.
pub async fn reach(to: SocketAddr, wait: Duration) -> Reach {
    match tokio::time::timeout(wait, tokio::net::TcpStream::connect(to)).await {
        Ok(Ok(_)) => Reach::Answers,
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::ConnectionRefused => Reach::NoBox,
        _ => Reach::Silent,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::invite_address::{SHARED_NETWORK, SHARED_PREFIX};

    #[test]
    fn tells_missing_off_and_on_apart() {
        let first = u32::from(SHARED_NETWORK);
        let last = first + (1 << (32 - SHARED_PREFIX)) - 1;
        let [own, below, above] = [last, first - 1, last + 1].map(Ipv4Addr::from);
        for (installed, addresses, want) in [
            (false, vec![], TailscaleState::Missing),
            (true, vec![], TailscaleState::Off),
            // Another VPN is not Tailscale.
            (true, vec![below, above], TailscaleState::Off),
            (false, vec![below], TailscaleState::Missing),
            (true, vec![below, own], TailscaleState::On),
            (false, vec![own], TailscaleState::On),
        ] {
            assert_eq!(state(installed, &addresses), want);
        }
        assert_eq!(serde_json::to_string(&TailscaleState::Missing).unwrap(), "\"missing\"");
    }

    #[test]
    fn only_a_contacts_private_network_address_is_tried() {
        let first = u32::from(SHARED_NETWORK);
        let inside = SocketAddr::from((Ipv4Addr::from(first + 9), 9736));
        assert_eq!(private_address(&inside.to_string()), Some(inside));
        let below = SocketAddr::from((Ipv4Addr::from(first - 1), 9736)).to_string();
        let no_port = SocketAddr::from((Ipv4Addr::from(first + 9), 0)).to_string();
        for other in [below.as_str(), no_port.as_str(), "0.0.0.0:0", "127.0.0.1:9736", "203.0.113.5:9736", "box.example.org:9736", ""] {
            assert_eq!(private_address(other), None, "{other}");
        }
    }

    #[tokio::test]
    async fn tells_a_listening_box_from_a_closed_port_and_sends_nothing() {
        use tokio::io::AsyncReadExt;
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let at = listener.local_addr().unwrap();
        let heard = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut got = Vec::new();
            let _ = socket.read_to_end(&mut got).await;
            got
        });
        assert_eq!(reach(at, Duration::from_secs(3)).await, Reach::Answers);
        assert!(heard.await.unwrap().is_empty());
        // The listener is gone: the computer still answers, with a refusal.
        assert_eq!(reach(at, Duration::from_secs(3)).await, Reach::NoBox);
        assert_eq!(serde_json::to_string(&Reach::NoBox).unwrap(), "\"no_box\"");
    }

    #[test]
    fn looks_for_the_bundle_only() {
        let dir = std::env::temp_dir().join(format!("bitsov-tailscale-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!installed(&[&dir]));
        // A file of that name is not an app.
        std::fs::write(dir.join(APP), b"").unwrap();
        assert!(!installed(&[&dir]));
        std::fs::remove_file(dir.join(APP)).unwrap();
        std::fs::create_dir(dir.join(APP)).unwrap();
        assert!(installed(&[Path::new("/nowhere"), &dir]));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn opens_the_second_app_when_the_first_is_not_here_and_says_when_neither_is() {
        let targets: &[&[&str]] = &[&["-b", BUNDLE_IDS[0]], &["-b", BUNDLE_IDS[1]]];
        let mut asked = Vec::new();
        assert!(open_first(|args| { asked.push(args.join(" ")); args[1] == BUNDLE_IDS[1] }, targets).is_ok());
        assert_eq!(asked, ["-b io.tailscale.ipn.macos", "-b io.tailscale.ipn.macsys"]);
        assert!(open_first(|_| false, targets).is_err());
    }
}
