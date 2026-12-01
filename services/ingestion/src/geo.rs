//! Server-side coarse location (protocol README, "Server-side enrichment:
//! coarse location").
//!
//! * The client IP comes from the TCP peer, or — only with `TRUST_PROXY=true`
//!   — the first address of `X-Forwarded-For`.
//! * It is resolved **once per batch** against the DB-IP City Lite database
//!   and then dropped: it is never stored, logged, sent to ClickHouse or
//!   Postgres, or included in an error message. Only the country / region /
//!   city *names* allowed by the project's `geo_level` are kept.
//! * Private, loopback, link-local, CGNAT, documentation, multicast and other
//!   non-global addresses resolve to nothing.
//! * `/geo` reports fold every group with fewer than `GEO_MIN_USERS` users
//!   into an `"other"` bucket (k-anonymity), see [`fold_k_anonymous`].

use std::cmp::Reverse;
use std::collections::HashMap;
use std::convert::Infallible;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::Path;

use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::HeaderMap;
use axum::http::request::Parts;
use serde::Serialize;

/// Per-project storage granularity (`projects.geo_level`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GeoLevel {
    Off,
    Country,
    #[default]
    Region,
    City,
}

impl GeoLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            GeoLevel::Off => "off",
            GeoLevel::Country => "country",
            GeoLevel::Region => "region",
            GeoLevel::City => "city",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "off" => Some(GeoLevel::Off),
            "country" => Some(GeoLevel::Country),
            "region" => Some(GeoLevel::Region),
            "city" => Some(GeoLevel::City),
            _ => None,
        }
    }
}

/// What the database knows about an address (all fields may be empty).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GeoInfo {
    /// ISO 3166-1 alpha-2, upper-case.
    pub country: String,
    /// English name of the first (largest) subdivision.
    pub region: String,
    /// English city name.
    pub city: String,
}

/// The values written to `geo_country` / `geo_region` / `geo_city` (`''` = absent).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GeoFields {
    pub country: String,
    pub region: String,
    pub city: String,
}

impl GeoFields {
    /// Keep only what `level` allows. A region/city without a valid country
    /// is dropped as well (nothing is stored then).
    pub fn for_level(level: GeoLevel, info: &GeoInfo) -> Self {
        let country = info.country.trim().to_ascii_uppercase();
        if level == GeoLevel::Off || !is_country_code(&country) {
            return Self::default();
        }
        let clean = |s: &str| s.trim().chars().take(128).collect::<String>();
        Self {
            region: if level >= GeoLevel::Region {
                clean(&info.region)
            } else {
                String::new()
            },
            city: if level >= GeoLevel::City {
                clean(&info.city)
            } else {
                String::new()
            },
            country,
        }
    }
}

/// `^[A-Z]{2}$`
pub fn is_country_code(s: &str) -> bool {
    s.len() == 2 && s.bytes().all(|b| b.is_ascii_uppercase())
}

/// IP → location lookup (DB-IP in production, fakes in tests).
pub trait GeoResolver: Send + Sync {
    fn lookup(&self, ip: IpAddr) -> Option<GeoInfo>;
}

/// DB-IP "IP to City Lite" (MMDB) via the `maxminddb` crate.
///
/// The file is **memory-mapped** rather than read into the heap: the ~125 MB
/// database then lives in the (shared, evictable) page cache and only the
/// pages touched by lookups become resident, instead of 125 MB of private
/// heap per process.
pub struct DbIp {
    reader: maxminddb::Reader<maxminddb::Mmap>,
}

impl DbIp {
    pub fn open(path: &Path) -> Result<Self, String> {
        // SAFETY: the database file is mounted read-only and replaced only by
        // `download.sh` (write to a temp file + rename, which leaves the
        // mapped inode untouched); the server is restarted to pick it up.
        let reader = unsafe { maxminddb::Reader::open_mmap(path) }.map_err(|e| e.to_string())?;
        let db = Self { reader };
        // Sanity check: a well-known public resolver must resolve to a country.
        if db
            .lookup(IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8)))
            .is_none_or(|g| g.country.is_empty())
        {
            return Err("database returned no country for a test lookup".into());
        }
        Ok(db)
    }

    pub fn description(&self) -> String {
        let m = self.reader.metadata();
        format!("{} (build epoch {})", m.database_type, m.build_epoch)
    }
}

impl GeoResolver for DbIp {
    fn lookup(&self, ip: IpAddr) -> Option<GeoInfo> {
        let city: maxminddb::geoip2::City = self.reader.lookup(ip).ok()?.decode().ok()??;
        Some(GeoInfo {
            country: city.country.iso_code.unwrap_or_default().to_string(),
            region: city
                .subdivisions
                .first()
                .and_then(|s| s.names.english)
                .unwrap_or_default()
                .to_string(),
            city: city.city.names.english.unwrap_or_default().to_string(),
        })
    }
}

/// Open `GEOIP_DB_PATH`; `None` (geo disabled) when unset, missing or
/// unreadable. Logs exactly once. The path is logged, never an IP.
pub fn load(path: Option<&str>) -> Option<std::sync::Arc<dyn GeoResolver>> {
    let Some(path) = path.map(str::trim).filter(|p| !p.is_empty()) else {
        tracing::info!("GEOIP_DB_PATH not set: coarse location disabled");
        return None;
    };
    match DbIp::open(Path::new(path)) {
        Ok(db) => {
            tracing::info!(path, db = %db.description(), "coarse location enabled (IP Geolocation by DB-IP)");
            Some(std::sync::Arc::new(db))
        }
        Err(e) => {
            tracing::warn!(path, error = %e, "GeoIP database unavailable: coarse location disabled");
            None
        }
    }
}

// ------------------------------------------------------------------ client IP

/// The TCP peer address when the server runs with
/// `into_make_service_with_connect_info` (`None` otherwise, e.g. in tests).
#[derive(Debug, Clone, Copy)]
pub struct PeerAddr(pub Option<SocketAddr>);

impl<S: Send + Sync> FromRequestParts<S> for PeerAddr {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        Ok(PeerAddr(
            parts
                .extensions
                .get::<ConnectInfo<SocketAddr>>()
                .map(|c| c.0),
        ))
    }
}

/// The address to geolocate: the first `X-Forwarded-For` entry when
/// `trust_proxy` (falling back to the peer if it is absent or unparsable),
/// otherwise the peer.
pub fn client_ip(
    headers: &HeaderMap,
    peer: Option<SocketAddr>,
    trust_proxy: bool,
) -> Option<IpAddr> {
    let peer = peer.map(|p| p.ip());
    if !trust_proxy {
        return peer;
    }
    let first = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .and_then(parse_forwarded_ip);
    first.or(peer)
}

/// One `X-Forwarded-For` element: `1.2.3.4`, `1.2.3.4:5678`, `2001:db8::1`,
/// `[2001:db8::1]` or `[2001:db8::1]:443` (surrounding spaces allowed).
pub fn parse_forwarded_ip(raw: &str) -> Option<IpAddr> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 64 {
        return None;
    }
    if let Ok(ip) = s.parse::<IpAddr>() {
        return Some(ip);
    }
    if let Some(rest) = s.strip_prefix('[') {
        let (inner, _) = rest.split_once(']')?;
        return inner.parse::<Ipv6Addr>().ok().map(IpAddr::V6);
    }
    s.parse::<SocketAddr>().ok().map(|a| a.ip())
}

/// True only for globally routable unicast addresses worth geolocating.
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public_v4(v4);
            }
            is_public_v6(v6)
        }
    }
}

fn is_public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_unspecified()
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_multicast()
        || a == 0                                   // 0.0.0.0/8 "this network"
        || (a == 100 && (64..128).contains(&b))     // 100.64.0.0/10 CGNAT
        || (a == 192 && b == 0 && c == 0)           // 192.0.0.0/24 IETF protocol
        || (a == 198 && (b == 18 || b == 19))       // 198.18.0.0/15 benchmarking
        || a >= 240) // 240.0.0.0/4 reserved
}

fn is_public_v6(ip: Ipv6Addr) -> bool {
    let seg = ip.segments();
    // Only global unicast (2000::/3) is routable on the internet.
    if seg[0] & 0xe000 != 0x2000 {
        return false;
    }
    // 2001:db8::/32 documentation, 2001::/23 IETF protocol assignments
    // (Teredo, benchmarking, ORCHID …), 3fff::/20 documentation.
    !(seg[0] == 0x2001 && (seg[1] == 0x0db8 || seg[1] < 0x0200)
        || (seg[0] == 0x3fff && seg[1] < 0x1000))
}

/// Resolve the batch's location for `level`. The IP is consumed here and
/// never leaves this function in any form other than the returned names.
pub fn resolve(
    resolver: Option<&dyn GeoResolver>,
    level: GeoLevel,
    ip: Option<IpAddr>,
) -> GeoFields {
    // `::ffff:a.b.c.d` is looked up as the IPv4 address it carries.
    match (resolver, ip.map(|ip| ip.to_canonical())) {
        (Some(r), Some(ip)) if level != GeoLevel::Off && is_public(ip) => r
            .lookup(ip)
            .map(|info| GeoFields::for_level(level, &info))
            .unwrap_or_default(),
        _ => GeoFields::default(),
    }
}

// ------------------------------------------------------------------ k-anonymity

/// Placeholder for folded groups.
pub const OTHER: &str = "other";

/// One `/geo` group as counted by the store (`''` = absent).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GeoCount {
    pub country: String,
    pub region: String,
    pub city: String,
    pub users: u64,
    pub sessions: u64,
}

/// One `/geo` response row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct GeoRow {
    pub country: String,
    /// Present for `level=region|city` (`null` when unknown).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub region: Option<Option<String>>,
    /// Present for `level=city` (`null` when unknown).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub city: Option<Option<String>>,
    pub users: u64,
    pub sessions: u64,
}

pub const MAX_GEO_ROWS: usize = 200;

/// k-anonymity folding.
///
/// `rows` are counted at `level`; `countries` / `regions` are the exact
/// parent-level user counts (needed for `region` / `city`). Hierarchically:
///
/// 1. a row whose **country** has `< k` users goes to the global
///    `{"country":"other"}` bucket (region/city `null`);
/// 2. at `city` level, a row whose **(country, region)** has `< k` users goes
///    to `{country, region:"other", city:null}`;
/// 3. a row itself with `< k` users goes to its parent's `"other"` bucket:
///    `{"other"}` (country level), `{country, "other"}` (region level) or
///    `{country, region, "other"}` (city level).
///
/// Bucket counts are the sums of the folded rows (a user seen in several
/// folded groups is counted once per group). Sorted by `users` desc, then
/// by name, at most [`MAX_GEO_ROWS`] rows.
pub fn fold_k_anonymous(
    level: GeoLevel,
    rows: &[GeoCount],
    countries: &HashMap<String, u64>,
    regions: &HashMap<(String, String), u64>,
    k: u64,
) -> Vec<GeoRow> {
    let mut out: HashMap<(String, String, String), (u64, u64)> = HashMap::new();
    for r in rows {
        let parent_country_small =
            level >= GeoLevel::Region && countries.get(&r.country).copied().unwrap_or(0) < k;
        let parent_region_small = level == GeoLevel::City
            && regions
                .get(&(r.country.clone(), r.region.clone()))
                .copied()
                .unwrap_or(0)
                < k;
        let key = if parent_country_small {
            (OTHER.to_string(), String::new(), String::new())
        } else if parent_region_small {
            (r.country.clone(), OTHER.to_string(), String::new())
        } else if r.users < k {
            match level {
                GeoLevel::City => (r.country.clone(), r.region.clone(), OTHER.to_string()),
                GeoLevel::Region => (r.country.clone(), OTHER.to_string(), String::new()),
                _ => (OTHER.to_string(), String::new(), String::new()),
            }
        } else {
            match level {
                GeoLevel::City => (r.country.clone(), r.region.clone(), r.city.clone()),
                GeoLevel::Region => (r.country.clone(), r.region.clone(), String::new()),
                _ => (r.country.clone(), String::new(), String::new()),
            }
        };
        let e = out.entry(key).or_default();
        e.0 += r.users;
        e.1 += r.sessions;
    }
    let opt = |s: String| if s.is_empty() { None } else { Some(s) };
    let mut rows: Vec<GeoRow> = out
        .into_iter()
        .map(|((country, region, city), (users, sessions))| GeoRow {
            country,
            region: (level >= GeoLevel::Region).then(|| opt(region)),
            city: (level == GeoLevel::City).then(|| opt(city)),
            users,
            sessions,
        })
        .collect();
    rows.sort_by(|a, b| {
        (
            Reverse(a.users),
            Reverse(a.sessions),
            &a.country,
            &a.region,
            &a.city,
        )
            .cmp(&(
                Reverse(b.users),
                Reverse(b.sessions),
                &b.country,
                &b.region,
                &b.city,
            ))
    });
    rows.truncate(MAX_GEO_ROWS);
    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn private_and_reserved_v4() {
        for s in [
            "10.1.2.3",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "127.0.0.1",
            "169.254.10.1",
            "100.64.0.1",
            "100.127.255.254",
            "0.0.0.0",
            "0.1.2.3",
            "255.255.255.255",
            "192.0.2.5",
            "198.51.100.7",
            "203.0.113.9",
            "224.0.0.1",
            "198.18.0.1",
            "240.0.0.1",
            "192.0.0.8",
        ] {
            assert!(!is_public(ip(s)), "{s} must not be public");
        }
        for s in [
            "8.8.8.8",
            "1.1.1.1",
            "49.36.0.1",
            "100.63.255.255",
            "100.128.0.1",
            "172.32.0.1",
        ] {
            assert!(is_public(ip(s)), "{s} must be public");
        }
    }

    #[test]
    fn private_and_reserved_v6() {
        for s in [
            "::",
            "::1",
            "fe80::1",
            "fc00::1",
            "fd12:3456::1",
            "ff02::1",
            "2001:db8::1",
            "::ffff:10.0.0.1",
            "::ffff:192.168.0.1",
            "::ffff:127.0.0.1",
            "::ffff:100.64.1.1",
            "2001::1",
            "3fff::1",
            "64:ff9b::808:808",
        ] {
            assert!(!is_public(ip(s)), "{s} must not be public");
        }
        for s in [
            "2001:4860:4860::8888",
            "2a00:1450:4001::1",
            "::ffff:8.8.8.8",
        ] {
            assert!(is_public(ip(s)), "{s} must be public");
        }
    }

    fn xff(v: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert("x-forwarded-for", HeaderValue::from_str(v).unwrap());
        h
    }

    #[test]
    fn forwarded_for_parsing() {
        let peer: Option<SocketAddr> = Some("172.18.0.1:51000".parse().unwrap());
        // Trusted: first hop wins, spaces tolerated.
        assert_eq!(client_ip(&xff("8.8.8.8"), peer, true), Some(ip("8.8.8.8")));
        assert_eq!(
            client_ip(&xff("  49.36.1.2 , 10.0.0.1, 172.18.0.1"), peer, true),
            Some(ip("49.36.1.2"))
        );
        assert_eq!(
            client_ip(&xff("[2a00:1450:4001::1]:443, 1.1.1.1"), peer, true),
            Some(ip("2a00:1450:4001::1"))
        );
        assert_eq!(
            client_ip(&xff("2a00:1450:4001::1"), peer, true),
            Some(ip("2a00:1450:4001::1"))
        );
        assert_eq!(
            client_ip(&xff("8.8.4.4:1234"), peer, true),
            Some(ip("8.8.4.4"))
        );
        // Garbage / empty first element -> peer.
        for bad in [
            "garbage",
            "",
            " , 8.8.8.8",
            "unknown",
            "1.2.3.4.5",
            "[::1",
            "999.1.1.1",
        ] {
            assert_eq!(
                client_ip(&xff(bad), peer, true),
                Some(ip("172.18.0.1")),
                "{bad:?}"
            );
        }
        // No header -> peer; no peer either -> None.
        assert_eq!(
            client_ip(&HeaderMap::new(), peer, true),
            Some(ip("172.18.0.1"))
        );
        assert_eq!(client_ip(&HeaderMap::new(), None, true), None);
        // Not trusted: the header is ignored entirely.
        assert_eq!(
            client_ip(&xff("8.8.8.8"), peer, false),
            Some(ip("172.18.0.1"))
        );
        assert_eq!(client_ip(&xff("8.8.8.8"), None, false), None);
    }

    fn info() -> GeoInfo {
        GeoInfo {
            country: "in".into(),
            region: "Telangana".into(),
            city: "Hyderabad".into(),
        }
    }

    #[test]
    fn level_to_fields() {
        assert_eq!(
            GeoFields::for_level(GeoLevel::Off, &info()),
            GeoFields::default()
        );
        assert_eq!(
            GeoFields::for_level(GeoLevel::Country, &info()),
            GeoFields {
                country: "IN".into(),
                ..Default::default()
            }
        );
        assert_eq!(
            GeoFields::for_level(GeoLevel::Region, &info()),
            GeoFields {
                country: "IN".into(),
                region: "Telangana".into(),
                city: String::new()
            }
        );
        assert_eq!(
            GeoFields::for_level(GeoLevel::City, &info()),
            GeoFields {
                country: "IN".into(),
                region: "Telangana".into(),
                city: "Hyderabad".into()
            }
        );
        // No/invalid country -> nothing at all.
        let bad = GeoInfo {
            country: "ZZZ".into(),
            ..info()
        };
        assert_eq!(
            GeoFields::for_level(GeoLevel::City, &bad),
            GeoFields::default()
        );
        for l in ["off", "country", "region", "city"] {
            assert_eq!(GeoLevel::parse(l).unwrap().as_str(), l);
        }
        assert_eq!(GeoLevel::parse("CITY"), None);
        assert_eq!(GeoLevel::default(), GeoLevel::Region);
    }

    struct Fixed;
    impl GeoResolver for Fixed {
        fn lookup(&self, _ip: IpAddr) -> Option<GeoInfo> {
            Some(info())
        }
    }

    #[test]
    fn resolve_skips_private_and_off() {
        let r: &dyn GeoResolver = &Fixed;
        assert_eq!(
            resolve(Some(r), GeoLevel::Country, Some(ip("8.8.8.8"))).country,
            "IN"
        );
        assert_eq!(
            resolve(Some(r), GeoLevel::City, Some(ip("10.0.0.1"))),
            GeoFields::default()
        );
        assert_eq!(
            resolve(Some(r), GeoLevel::Off, Some(ip("8.8.8.8"))),
            GeoFields::default()
        );
        assert_eq!(
            resolve(None, GeoLevel::City, Some(ip("8.8.8.8"))),
            GeoFields::default()
        );
        assert_eq!(resolve(Some(r), GeoLevel::City, None), GeoFields::default());
    }

    fn c(country: &str, region: &str, city: &str, users: u64) -> GeoCount {
        GeoCount {
            country: country.into(),
            region: region.into(),
            city: city.into(),
            users,
            sessions: users * 2,
        }
    }

    #[test]
    fn folds_small_countries() {
        let rows = vec![
            c("IN", "", "", 40),
            c("US", "", "", 9),
            c("DE", "", "", 3),
            c("FR", "", "", 1),
        ];
        let out = fold_k_anonymous(
            GeoLevel::Country,
            &rows,
            &HashMap::new(),
            &HashMap::new(),
            5,
        );
        let got: Vec<(&str, u64, u64)> = out
            .iter()
            .map(|r| (r.country.as_str(), r.users, r.sessions))
            .collect();
        assert_eq!(got, vec![("IN", 40, 80), ("US", 9, 18), ("other", 4, 8)]);
        assert!(out.iter().all(|r| r.region.is_none() && r.city.is_none()));
        let j = serde_json::to_value(&out[0]).unwrap();
        assert!(j.get("region").is_none());
    }

    #[test]
    fn folds_regions_per_parent_and_small_parents_globally() {
        let rows = vec![
            c("IN", "Telangana", "", 20),
            c("IN", "Karnataka", "", 2),
            c("IN", "Kerala", "", 1),
            c("IN", "", "", 6),
            c("DE", "Berlin", "", 3), // DE total 3 < 5 -> global other
        ];
        let countries = HashMap::from([("IN".to_string(), 29), ("DE".to_string(), 3)]);
        let out = fold_k_anonymous(GeoLevel::Region, &rows, &countries, &HashMap::new(), 5);
        let got: Vec<(&str, Option<&str>, u64)> = out
            .iter()
            .map(|r| {
                (
                    r.country.as_str(),
                    r.region.as_ref().unwrap().as_deref(),
                    r.users,
                )
            })
            .collect();
        assert_eq!(
            got,
            vec![
                ("IN", Some("Telangana"), 20),
                ("IN", None, 6),
                ("IN", Some("other"), 3),
                ("other", None, 3),
            ]
        );
    }

    #[test]
    fn folds_cities_hierarchically() {
        let rows = vec![
            c("IN", "Telangana", "Hyderabad", 10),
            c("IN", "Telangana", "Warangal", 2),
            c("IN", "Kerala", "Kochi", 2), // Kerala total 2 -> (IN, other)
            c("US", "California", "San Jose", 4), // US total 4 -> global other
        ];
        let countries = HashMap::from([("IN".to_string(), 14), ("US".to_string(), 4)]);
        let regions = HashMap::from([
            (("IN".to_string(), "Telangana".to_string()), 12),
            (("IN".to_string(), "Kerala".to_string()), 2),
            (("US".to_string(), "California".to_string()), 4),
        ]);
        let out = fold_k_anonymous(GeoLevel::City, &rows, &countries, &regions, 5);
        let got: Vec<(&str, Option<&str>, Option<&str>, u64)> = out
            .iter()
            .map(|r| {
                (
                    r.country.as_str(),
                    r.region.as_ref().unwrap().as_deref(),
                    r.city.as_ref().unwrap().as_deref(),
                    r.users,
                )
            })
            .collect();
        assert_eq!(
            got,
            vec![
                ("IN", Some("Telangana"), Some("Hyderabad"), 10),
                ("other", None, None, 4),
                ("IN", Some("Telangana"), Some("other"), 2),
                ("IN", Some("other"), None, 2),
            ]
        );
        // Nothing below k survives unfolded.
        assert!(out.iter().all(|r| r.users >= 5
            || r.country == OTHER
            || r.region.as_ref().unwrap().as_deref() == Some(OTHER)
            || r.city.as_ref().unwrap().as_deref() == Some(OTHER)));
    }

    /// Runs against the real DB-IP file when it has been downloaded
    /// (`infra/geoip/download.sh`); skipped otherwise.
    #[test]
    fn real_dbip_database_if_present() {
        let path =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../infra/geoip/dbip-city-lite.mmdb");
        if !path.exists() {
            eprintln!("skipped: {} not downloaded", path.display());
            return;
        }
        let db = DbIp::open(&path).unwrap();
        let us = db.lookup(ip("8.8.8.8")).unwrap();
        assert_eq!(us.country, "US");
        let de = db.lookup(ip("5.9.0.1")).unwrap();
        assert_eq!(de.country, "DE");
        // IPv6 works too (DB-IP's answer for this block varies by month).
        let v6 = db.lookup(ip("2001:4860:4860::8888")).unwrap();
        assert!(is_country_code(&v6.country), "{v6:?}");
        assert!(load(Some("/definitely/missing.mmdb")).is_none());
        assert!(load(None).is_none());
    }

    #[test]
    fn k_zero_or_one_keeps_everything_and_limits_rows() {
        let rows: Vec<GeoCount> = (0..300).map(|i| c(&format!("C{i}"), "", "", 1)).collect();
        let out = fold_k_anonymous(
            GeoLevel::Country,
            &rows,
            &HashMap::new(),
            &HashMap::new(),
            1,
        );
        assert_eq!(out.len(), MAX_GEO_ROWS);
        assert!(out.iter().all(|r| r.country != OTHER));
    }
}
