//! Private addresses monitors may reach, opted into by the operator with
//! `SENTORI_MONITOR_PRIVATE_TARGETS` (comma-separated CIDRs and hostnames).
//! Webhooks and other outbound requests never use this list.
use std::net::IpAddr;
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Cidr {
    network: IpAddr,
    prefix: u8,
}

impl Cidr {
    fn parse(value: &str) -> Option<Self> {
        let (address, prefix) = match value.split_once('/') {
            Some((address, prefix)) => (address, Some(prefix)),
            None => (value, None),
        };
        let network: IpAddr = address.parse().ok()?;
        let max = if network.is_ipv4() { 32 } else { 128 };
        let prefix = match prefix {
            Some(p) => p.parse::<u8>().ok().filter(|p| *p <= max)?,
            None => max,
        };
        Some(Self { network, prefix })
    }

    fn contains(self, ip: IpAddr) -> bool {
        match (self.network, ip) {
            (IpAddr::V4(n), IpAddr::V4(ip)) => {
                let mask = u32::MAX
                    .checked_shl(32 - u32::from(self.prefix))
                    .unwrap_or(0);
                u32::from(n) & mask == u32::from(ip) & mask
            }
            (IpAddr::V6(n), IpAddr::V6(ip)) => {
                let mask = u128::MAX
                    .checked_shl(128 - u32::from(self.prefix))
                    .unwrap_or(0);
                u128::from(n) & mask == u128::from(ip) & mask
            }
            _ => false,
        }
    }
}

/// Link-local (cloud metadata), unspecified, multicast and broadcast stay
/// unreachable whatever the operator lists.
fn always_blocked(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, ..] = ip.octets();
            a == 0 || (a == 169 && b == 254) || a >= 224
        }
        IpAddr::V6(ip) => {
            if let Some(v4) = ip.to_ipv4_mapped() {
                return always_blocked(IpAddr::V4(v4));
            }
            let s = ip.segments();
            ip.is_unspecified() || (s[0] & 0xffc0) == 0xfe80 || (s[0] & 0xff00) == 0xff00
        }
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Targets {
    cidrs: Vec<Cidr>,
    hosts: Vec<String>,
}

fn normal_host(host: &str) -> String {
    host.trim_matches(['[', ']'])
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

impl Targets {
    pub fn parse(value: &str) -> Result<Self, String> {
        let mut targets = Self::default();
        for entry in value.split(',').map(str::trim).filter(|e| !e.is_empty()) {
            if entry.contains('/') || entry.parse::<IpAddr>().is_ok() {
                let cidr = Cidr::parse(entry).ok_or_else(|| format!("invalid CIDR {entry:?}"))?;
                if always_blocked(cidr.network) {
                    return Err(format!("{entry:?} is never reachable by monitors"));
                }
                targets.cidrs.push(cidr);
            } else if entry
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_'))
            {
                targets.hosts.push(normal_host(entry));
            } else {
                return Err(format!("invalid hostname {entry:?}"));
            }
        }
        Ok(targets)
    }

    pub fn any(&self) -> bool {
        !self.cidrs.is_empty() || !self.hosts.is_empty()
    }

    /// An IP literal in a URL, or an address a public hostname resolved to.
    pub fn allows_ip(&self, ip: IpAddr) -> bool {
        !always_blocked(ip) && self.cidrs.iter().any(|c| c.contains(ip))
    }

    /// A hostname the operator listed by name.
    pub fn allows_host(&self, host: &str) -> bool {
        let host = normal_host(host);
        self.hosts.contains(&host)
    }

    /// An address a listed hostname resolved to: the name is trusted, the
    /// always-blocked ranges are not.
    pub fn allows_resolved(&self, host: &str, ip: IpAddr) -> bool {
        self.allows_ip(ip) || (self.allows_host(host) && !always_blocked(ip))
    }
}

static TARGETS: OnceLock<Targets> = OnceLock::new();
static NONE: Targets = Targets {
    cidrs: Vec::new(),
    hosts: Vec::new(),
};

/// Read the operator's list once at boot; a malformed entry stops the server.
pub fn init() -> Result<(), String> {
    let value = std::env::var("SENTORI_MONITOR_PRIVATE_TARGETS").unwrap_or_default();
    let targets =
        Targets::parse(&value).map_err(|e| format!("SENTORI_MONITOR_PRIVATE_TARGETS: {e}"))?;
    if targets.any() {
        tracing::info!(
            cidrs = targets.cidrs.len(),
            hosts = targets.hosts.len(),
            "monitors may reach private targets"
        );
    }
    let _ = TARGETS.set(targets);
    Ok(())
}

pub fn monitors() -> &'static Targets {
    TARGETS.get().unwrap_or(&NONE)
}

pub fn none() -> &'static Targets {
    &NONE
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(value: &str) -> IpAddr {
        value
            .parse()
            .unwrap_or(IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED))
    }

    #[test]
    fn cidrs_and_hosts() {
        let t =
            Targets::parse("172.16.0.0/12, insight-push ,10.0.0.5,fd00::/8").unwrap_or_default();
        assert!(t.allows_ip(ip("172.18.0.3")));
        assert!(!t.allows_ip(ip("172.32.0.1")));
        assert!(t.allows_ip(ip("10.0.0.5")));
        assert!(!t.allows_ip(ip("10.0.0.6")));
        assert!(t.allows_ip(ip("fd12::1")));
        assert!(!t.allows_ip(ip("192.168.1.1")));
        assert!(t.allows_host("Insight-Push."));
        assert!(!t.allows_host("insight-push.evil.com"));
        assert!(t.allows_resolved("insight-push", ip("192.168.5.5")));
        assert!(!t.allows_resolved("other", ip("192.168.5.5")));
    }

    #[test]
    fn metadata_and_link_local_stay_blocked() {
        let t = Targets::parse("10.0.0.0/8,169.0.0.0/8,128.0.0.0/1,metadata").unwrap_or_default();
        for value in ["169.254.169.254", "0.0.0.0", "224.0.0.1", "255.255.255.255"] {
            assert!(!t.allows_ip(ip(value)), "{value}");
            assert!(!t.allows_resolved("metadata", ip(value)), "{value}");
        }
        for value in ["fe80::1", "::", "ff02::1", "::ffff:169.254.169.254"] {
            assert!(!t.allows_resolved("metadata", ip(value)), "{value}");
        }
        assert!(t.allows_ip(ip("10.1.2.3")));
    }

    #[test]
    fn rejects_bad_entries() {
        assert_eq!(Targets::parse(""), Ok(Targets::default()));
        assert!(Targets::parse("10.0.0.0/33").is_err());
        assert!(Targets::parse("169.254.0.0/16").is_err());
        assert!(Targets::parse("bad host").is_err());
        assert!(Targets::parse("http://x").is_err());
        assert!(Targets::parse("10.0.0.0/8").is_ok());
    }
}
