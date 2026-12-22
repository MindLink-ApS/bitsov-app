//! The address an invite carries: which ones a box can dial, and this Mac's own
//! private-network address to start the form with.
//!
//! The box that accepts an invite reads its address as a socket address. A name
//! is stored without one and is never dialled, so only an IP literal with a port
//! is taken here. The renderer (`src/control/inviteAddress.ts`) says why in plain
//! words; both sides read `tests/fixtures/invite-addresses.json`.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};

/// True for an IP literal with a port that another box could have.
pub fn dialable(addr: &str) -> bool {
    // A zone (`%1`) names an interface of one computer only.
    if addr.contains('%') {
        return false;
    }
    let Ok(socket) = addr.parse::<SocketAddr>() else { return false };
    let host = match socket.ip().to_canonical() {
        IpAddr::V4(v4) => {
            let [first, ..] = v4.octets();
            // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved and broadcast.
            !(v4.is_loopback() || v4.is_link_local() || first == 0 || first >= 224)
        }
        IpAddr::V6(v6) => {
            !(v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() || v6.is_unicast_link_local())
        }
    };
    socket.port() != 0 && host
}

/// Shared address space (RFC 6598), as network and prefix length: what private
/// networks such as Tailscale hand out.
pub const SHARED_NETWORK: Ipv4Addr = Ipv4Addr::new(100, 64, 0, 0);
pub const SHARED_PREFIX: u32 = 10;

pub(crate) fn shared(ip: Ipv4Addr) -> bool {
    let host_bits = 32 - SHARED_PREFIX;
    u32::from(ip) >> host_bits == u32::from(SHARED_NETWORK) >> host_bits
}

/// `[network] listen_addr` from the box's own config. The app always writes it;
/// a config without it is not guessed at.
pub fn listen_addr(config: &str) -> Option<SocketAddr> {
    toml::from_str::<toml::Value>(config).ok()?.get("network")?.get("listen_addr")?.as_str()?.parse().ok()
}

/// The private-network address the box listens on. Two different ones: neither is
/// offered, because nothing here says which network the other person is on.
pub fn private_network(listen: SocketAddr, addresses: &[Ipv4Addr]) -> Option<String> {
    let mut found = addresses.iter().copied()
        .filter(|ip| shared(*ip) && (listen.ip().is_unspecified() || listen.ip() == IpAddr::V4(*ip)));
    let ip = found.next()?;
    (listen.port() != 0 && found.all(|other| other == ip)).then(|| SocketAddr::from((ip, listen.port())).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_exactly_the_addresses_the_form_takes() {
        let cases: std::collections::BTreeMap<String, Vec<String>> =
            serde_json::from_str(include_str!("../../tests/fixtures/invite-addresses.json")).unwrap();
        assert_eq!(cases.len(), 7);
        for (kind, addresses) in cases {
            let usable = ["home", "private", "public"].contains(&kind.as_str());
            assert!(!addresses.is_empty());
            for addr in addresses {
                assert_eq!(dialable(&addr), usable, "{kind}: {addr}");
            }
        }
    }

    #[test]
    fn offers_only_a_private_network_address_the_box_listens_on() {
        let any: SocketAddr = "0.0.0.0:9736".parse().unwrap();
        // The range's first and last address, and the ones just outside it.
        let first = u32::from(SHARED_NETWORK);
        let last = first + (1 << (32 - SHARED_PREFIX)) - 1;
        let [own, other, below, above] = [last, first, first - 1, last + 1].map(Ipv4Addr::from);
        let home = Ipv4Addr::new(10, 0, 0, 5);
        let offer = |ip: Ipv4Addr, port: u16| Some(format!("{ip}:{port}"));
        assert_eq!(private_network(any, &[other]), offer(other, 9736));
        assert_eq!(private_network(any, &[home, own]), offer(own, 9736));
        assert_eq!(private_network(any, &[own, own]), offer(own, 9736));
        assert_eq!(private_network(SocketAddr::from((own, 9000)), &[other, own]), offer(own, 9000));
        // Nothing to offer: no such address, the box listens elsewhere, or two networks.
        assert_eq!(private_network(any, &[home, below, above]), None);
        assert_eq!(private_network("127.0.0.1:9736".parse().unwrap(), &[own]), None);
        assert_eq!(private_network("0.0.0.0:0".parse().unwrap(), &[own]), None);
        assert_eq!(private_network(any, &[own, other]), None);
        assert_eq!(private_network(any, &[]), None);
    }

    #[test]
    fn reads_the_listen_address_from_the_box_config_only() {
        assert_eq!(listen_addr("[network]\nlisten_addr = \"0.0.0.0:9736\"\n"), "0.0.0.0:9736".parse().ok());
        assert_eq!(listen_addr(include_str!("bootstrap-product.toml")), "0.0.0.0:9736".parse().ok());
        for config in ["", "not toml", "[network]\ntier = \"T2\"\n", "[api]\nlisten_addr = \"0.0.0.0:9736\"\n", "[network]\nlisten_addr = \"x\"\n"] {
            assert_eq!(listen_addr(config), None, "{config}");
        }
    }
}
