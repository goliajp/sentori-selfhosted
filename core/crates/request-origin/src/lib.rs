//! Request-scoped source IP, accepting forwarding only from explicitly trusted peers.
use axum::{
    extract::{ConnectInfo, Request, State},
    http::HeaderMap,
    middleware::Next,
    response::Response,
};
use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
};

tokio::task_local! { static SOURCE_IP: Option<IpAddr>; }

/// A trusted proxy address or network.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Network {
    base: IpAddr,
    prefix: u8,
}

impl Network {
    fn parse(entry: &str) -> Result<Self, InvalidProxy> {
        let invalid = || InvalidProxy(entry.to_owned());
        let (addr, prefix) = match entry.split_once('/') {
            Some((addr, prefix)) => (addr, Some(prefix)),
            None => (entry, None),
        };
        let base = canonical(addr.parse::<IpAddr>().map_err(|_| invalid())?);
        let max = if base.is_ipv4() { 32 } else { 128 };
        let prefix = match prefix {
            None => max,
            Some(p) => p.parse::<u8>().map_err(|_| invalid())?,
        };
        // a zero-length prefix would trust every peer
        if prefix == 0 || prefix > max {
            return Err(invalid());
        }
        Ok(Self { base, prefix })
    }

    fn contains(self, ip: IpAddr) -> bool {
        match (self.base, ip) {
            (IpAddr::V4(net), IpAddr::V4(ip)) => {
                let mask = u32::MAX << (32 - u32::from(self.prefix));
                u32::from(net) & mask == u32::from(ip) & mask
            }
            (IpAddr::V6(net), IpAddr::V6(ip)) => {
                let mask = u128::MAX << (128 - u32::from(self.prefix));
                u128::from(net) & mask == u128::from(ip) & mask
            }
            _ => false,
        }
    }
}

/// Configuration entry that is neither an IP address nor a CIDR network.
#[derive(Debug, thiserror::Error)]
#[error(
    "invalid trusted proxy {0:?}: expected an IP address or a CIDR network with a non-zero prefix"
)]
pub struct InvalidProxy(String);

/// Proxy addresses and networks. Empty configuration trusts no proxy.
#[derive(Debug, Default)]
pub struct TrustedProxies(Vec<Network>);
impl TrustedProxies {
    /// Parse a comma-separated list of IP addresses and CIDR networks; invalid configuration fails startup.
    /// # Errors
    /// Returns an error for an entry that is not an address or network, or for a `/0` network
    /// (hostnames and wildcard trust are unsupported).
    pub fn parse(value: &str) -> Result<Self, InvalidProxy> {
        value
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(Network::parse)
            .collect::<Result<Vec<_>, _>>()
            .map(Self)
    }

    fn trusts(&self, ip: IpAddr) -> bool {
        self.0.iter().any(|n| n.contains(ip))
    }

    /// Walk `X-Forwarded-For` from the right while each hop is a trusted proxy and return the
    /// first untrusted address. Entries left of it were written by the client and are ignored.
    /// A malformed entry stops the walk at the last trusted hop; an untrusted peer ignores the header.
    #[must_use]
    pub fn resolve(&self, peer: IpAddr, headers: &HeaderMap) -> IpAddr {
        let mut hop = canonical(peer);
        if !self.trusts(hop) {
            return hop;
        }
        for line in headers.get_all("x-forwarded-for").iter().rev() {
            let Ok(line) = line.to_str() else {
                return hop;
            };
            for entry in line.rsplit(',') {
                let Ok(ip) = entry.trim().parse::<IpAddr>() else {
                    return hop;
                };
                hop = canonical(ip);
                if !self.trusts(hop) {
                    return hop;
                }
            }
        }
        hop
    }
}
fn canonical(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v) => v.to_ipv4_mapped().map_or(ip, IpAddr::V4),
        IpAddr::V4(_) => ip,
    }
}
/// Source for this request; background operations have no originating request.
#[must_use]
pub fn current() -> Option<String> {
    SOURCE_IP
        .try_with(|ip| ip.map(|v| v.to_string()))
        .ok()
        .flatten()
}

/// Establish context around the complete handler future; never trust headers without a socket peer.
pub async fn middleware(
    State(policy): State<Arc<TrustedProxies>>,
    req: Request,
    next: Next,
) -> Response {
    let ip = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|p| policy.resolve(p.0.ip(), req.headers()));
    SOURCE_IP.scope(ip, next.run(req)).await
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn resolve(policy: &TrustedProxies, peer: &str, xff: &[&str]) -> String {
        let mut h = HeaderMap::new();
        for v in xff {
            h.append("x-forwarded-for", v.parse().unwrap());
        }
        policy.resolve(peer.parse().unwrap(), &h).to_string()
    }

    #[test]
    fn forwarding_requires_trusted_peer() {
        let policy = TrustedProxies::parse("192.0.2.10, ::1").unwrap();
        let xff = ["203.0.113.99, 198.51.100.7"];
        assert_eq!(resolve(&policy, "192.0.2.10", &xff), "198.51.100.7");
        assert_eq!(resolve(&policy, "192.0.2.11", &xff), "192.0.2.11");
        assert_eq!(
            resolve(
                &policy,
                "::ffff:192.0.2.10",
                &["203.0.113.99, 198.51.100.7", "2001:db8::7"]
            ),
            "2001:db8::7"
        );
        assert_eq!(resolve(&policy, "192.0.2.10", &[]), "192.0.2.10");
    }

    #[test]
    fn every_trusted_hop_is_skipped_from_the_right() {
        let policy = TrustedProxies::parse("172.30.42.10, 100.64.0.0/10").unwrap();
        assert_eq!(
            resolve(&policy, "172.30.42.10", &["203.0.113.9, 100.91.34.47"]),
            "203.0.113.9"
        );
        // a client cannot choose its address by prepending entries
        assert_eq!(
            resolve(
                &policy,
                "172.30.42.10",
                &["1.2.3.4, 203.0.113.9, 100.91.34.47"]
            ),
            "203.0.113.9"
        );
        // hops are read across repeated header lines, last line rightmost
        assert_eq!(
            resolve(&policy, "172.30.42.10", &["203.0.113.9", "100.91.34.47"]),
            "203.0.113.9"
        );
        // a chain made only of trusted proxies resolves to its leftmost hop
        assert_eq!(
            resolve(&policy, "172.30.42.10", &["100.91.34.47"]),
            "100.91.34.47"
        );
    }

    #[test]
    fn malformed_entries_stop_at_the_last_trusted_hop() {
        let policy = TrustedProxies::parse("192.0.2.10, 100.64.0.0/10").unwrap();
        for bad in ["198.51.100.7,", "198.51.100.7, unknown", "garbage"] {
            assert_eq!(resolve(&policy, "192.0.2.10", &[bad]), "192.0.2.10");
        }
        assert_eq!(
            resolve(&policy, "192.0.2.10", &["garbage, 100.91.34.47"]),
            "100.91.34.47"
        );
    }

    #[test]
    fn networks_match_by_prefix() {
        let policy = TrustedProxies::parse("10.0.0.0/8, 2001:db8::/32").unwrap();
        let xff = ["203.0.113.9"];
        assert_eq!(resolve(&policy, "10.244.3.17", &xff), "203.0.113.9");
        assert_eq!(resolve(&policy, "11.0.0.1", &xff), "11.0.0.1");
        assert_eq!(resolve(&policy, "2001:db8:1::5", &xff), "203.0.113.9");
        assert_eq!(resolve(&policy, "2001:db9::5", &xff), "2001:db9::5");
        assert_eq!(resolve(&policy, "::ffff:10.1.2.3", &xff), "203.0.113.9");
    }

    #[test]
    fn broad_or_malformed_configuration_is_rejected() {
        for bad in [
            "*",
            "0.0.0.0/0",
            "::/0",
            "10.0.0.0/33",
            "2001:db8::/129",
            "10.0.0.0/",
            "proxy.local",
        ] {
            assert!(TrustedProxies::parse(bad).is_err(), "{bad}");
        }
        assert_eq!(TrustedProxies::parse("").unwrap().0, [] as [Network; 0]);
        assert!(TrustedProxies::parse("10.0.0.0/8, 192.0.2.1/32").is_ok());
    }

    #[tokio::test]
    async fn context_is_request_scoped_and_does_not_leak() {
        assert!(current().is_none());
        SOURCE_IP
            .scope(Some("192.0.2.1".parse().unwrap()), async {
                assert_eq!(current().as_deref(), Some("192.0.2.1"));
                assert!(tokio::spawn(async { current() }).await.unwrap().is_none());
            })
            .await;
        assert!(current().is_none());
    }
}
