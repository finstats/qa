//! Nothing from the real install may be published. This reads the live database (read-only) for the
//! values that identify it (server name, Jellyfin address, user names, public IP addresses, device
//! names) and searches every tracked file and every commit message for them.
//!
//! The Python version compiled one pattern per value and read every tracked file once per value:
//! 8.7 s on a real install. Here every file is read once and all values are looked for in one pass
//! (Aho–Corasick over lowercased text), then each hit is held to the same rule the pattern was:
//! not preceded by a word character or a dot, not followed by a word character.
use crate::Outcome;
use crate::rules::git;
use aho_corasick::AhoCorasick;
use regex::Regex;
use rusqlite::{Connection, OpenFlags};
use std::collections::{BTreeMap, BTreeSet};
use std::net::IpAddr;
use std::path::Path;

/// `db` is the live database to compare against: the one in `root` when not given, so that a repository
/// without one of its own (this suite) can be held to finstats'.
pub fn run(root: &Path, db: Option<&Path>) -> Outcome {
    let db = db.map(Path::to_path_buf).unwrap_or_else(|| root.join("data/finstats.db"));
    if !db.exists() {
        return Ok("no live database here; nothing to compare against".into());
    }
    let c = Connection::open_with_flags(&db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI).map_err(|e| e.to_string())?;
    let needles = needles(root, &c).map_err(|e| e.to_string())?;

    let files: Vec<String> = git(root, &["ls-files", "-z"])?.split('\0').filter(|f| !f.is_empty()).map(String::from).collect();
    let messages = git(root, &["log", "--all", "--format=%B"])?;
    let author = git(root, &["log", "-1", "--format=%ae"])?.trim().to_string();

    let values: Vec<(&String, &&str)> = needles.iter().collect();
    let lowered: Vec<String> = values.iter().map(|(v, _)| v.to_lowercase()).collect();
    let ac = AhoCorasick::new(&lowered).map_err(|e| e.to_string())?;
    let found_in = |text: &str| -> BTreeSet<usize> {
        let text = if author.is_empty() { text.to_string() } else { text.replace(&author, "") };
        let text = text.to_lowercase();
        let mut hit = BTreeSet::new();
        for m in ac.find_overlapping_iter(&text) {
            let before = text[..m.start()].chars().next_back();
            let after = text[m.end()..].chars().next();
            let word = |c: char| c.is_alphanumeric() || c == '_';
            if before.is_none_or(|c| !word(c) && c != '.') && after.is_none_or(|c| !word(c)) {
                hit.insert(m.pattern().as_usize());
            }
        }
        hit
    };

    let mut hits = BTreeSet::new();
    for f in &files {
        if [".png", ".ico", ".woff2", ".svg"].iter().any(|x| f.ends_with(x)) {
            continue;
        }
        let Ok(bytes) = std::fs::read(root.join(f)) else { continue };
        for i in found_in(&String::from_utf8_lossy(&bytes)) {
            hits.insert(format!("{} found in {f}", values[i].1));
        }
    }
    for i in found_in(&messages) {
        hits.insert(format!("{} found in a commit message", values[i].1));
    }
    let note = format!("checked {} values against {} files", needles.len(), files.len());
    if hits.is_empty() {
        Ok(note)
    } else {
        // The value itself is deliberately not printed.
        Err(format!("{note}\n{}", hits.into_iter().collect::<Vec<_>>().join("\n")))
    }
}

/// The values that would identify the real install, each with what kind of value it is.
fn needles(root: &Path, c: &Connection) -> rusqlite::Result<BTreeMap<String, &'static str>> {
    // Names used by the generated demo data are fine wherever they appear.
    let mut fixtures: BTreeSet<String> = ["alex", "maria", "jonas", "priya", "sam", "leo", "alice", "bob", "jellyfin", "finstats", "chrome", "firefox",
        "android", "iphone", "ipad", "samsung", "kodi", "unknown"].iter().map(|s| s.to_string()).collect();
    // An account that is or was finstats' home is public by definition: it is in the clone URL, and a former one stays
    // in the published history (commit messages naming the old image), even when the same word is somebody's Jellyfin name.
    let said = format!("{}\n{}", git(root, &["remote", "get-url", "origin"]).unwrap_or_default(), git(root, &["log", "--all", "--format=%B"]).unwrap_or_default());
    fixtures.extend(homes(&said));

    let mut needles = BTreeMap::new();
    let mut add = |kind: &'static str, value: Option<String>| {
        let v = value.unwrap_or_default().trim().to_string();
        if v.chars().count() >= 4 && !fixtures.contains(&v.to_lowercase()) {
            needles.insert(v, kind);
        }
    };
    let strings = |sql: &str| -> rusqlite::Result<Vec<Option<String>>> {
        let mut st = c.prepare(sql)?;
        st.query_map([], |r| r.get::<_, Option<String>>(0))?.collect()
    };
    let scheme = Regex::new(r"^https?://").unwrap();
    let host_of = |url: &str| scheme.replace(url, "").split('/').next().unwrap_or("").to_string();

    for v in strings("select value from settings where key in ('server_name')")? {
        add("server name", v);
    }
    for u in strings("select value from settings where key = 'jellyfin_url'")?.into_iter().flatten() {
        let host = host_of(&u);
        add("Jellyfin address", Some(host.clone()));
        add("Jellyfin address", host.split(':').next().map(String::from));
    }
    for v in strings("select value from settings where key in ('jellyfin_api_key', 'device_id')")? {
        add("secret", v);
    }
    // Connections to Sonarr, Radarr, Seerr and torrent clients (the table exists from 1.3.0 on).
    if c.query_row("select 1 from sqlite_master where name = 'services'", [], |_| Ok(())).is_ok() {
        let numeric = Regex::new(r"^[\d.]+(:\d+)?$").unwrap();
        let mut st = c.prepare("select url, username, secret from services")?;
        let rows: Vec<(Option<String>, Option<String>, Option<String>)> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<_, _>>()?;
        for (url, user, secret) in rows {
            let host = host_of(&url.unwrap_or_default());
            add("service address", Some(host.clone()));
            add("service secret", secret);
            add("service user name", user);
            let bare = host.split(':').next().unwrap_or("").to_string();
            if !numeric.is_match(&host) || bare.parse::<IpAddr>().is_ok_and(is_global) {
                add("service address", Some(bare));
            }
        }
    }
    for v in strings("select name from users union select distinct user_name from playbacks")? {
        add("user name", v);
    }
    for ip in strings("select distinct remote_ip from playbacks where remote_ip is not null union select ip from home_addresses")?.into_iter().flatten() {
        if ip.parse::<IpAddr>().is_ok_and(is_global) {
            add("public IP address", Some(ip));
        }
    }
    let personal = Regex::new(r"[’']s |\b(sin|sitt|min)\b").unwrap(); // "Somebody's iPhone"
    for d in strings("select distinct device_name from playbacks where device_name is not null")?.into_iter().flatten() {
        if personal.is_match(&d) {
            add("device name", Some(d));
        }
    }
    Ok(needles)
}

/// Every account a text names as a home of finstats: `github.com/<who>/finstats`, `ghcr.io/<who>/finstats`.
fn homes(text: &str) -> BTreeSet<String> {
    let home = Regex::new(r"(?i)(?:github\.com|ghcr\.io)[/:]([a-z0-9-]+)/finstats").unwrap();
    home.captures_iter(text).map(|c| c[1].to_lowercase()).collect()
}

/// Python's `ipaddress.ip_address(x).is_global`, table for table (CPython 3.14's IANA special-purpose lists).
pub fn is_global(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => v4_global(u32::from(a)),
        IpAddr::V6(a) => {
            if let Some(m) = a.to_ipv4_mapped() {
                return v4_global(u32::from(m));
            }
            let x = u128::from(a);
            let net = |s: &str, len: u32| {
                let n = u128::from(s.parse::<std::net::Ipv6Addr>().unwrap());
                len == 0 || (x ^ n) >> (128 - len) == 0
            };
            let private = [("::1", 128), ("::", 128), ("::ffff:0:0", 96), ("64:ff9b:1::", 48), ("100::", 64), ("2001::", 23), ("2001:db8::", 32),
                ("2002::", 16), ("3fff::", 20), ("fc00::", 7), ("fe80::", 10)];
            let except = [("2001:1::1", 128), ("2001:1::2", 128), ("2001:3::", 32), ("2001:4:112::", 48), ("2001:20::", 28), ("2001:30::", 28)];
            !(private.iter().any(|&(s, l)| net(s, l)) && !except.iter().any(|&(s, l)| net(s, l)))
        }
    }
}

fn v4_global(x: u32) -> bool {
    let net = |a: [u8; 4], len: u32| len == 0 || (x ^ u32::from_be_bytes(a)) >> (32 - len) == 0;
    let private = [([0, 0, 0, 0], 8), ([10, 0, 0, 0], 8), ([127, 0, 0, 0], 8), ([169, 254, 0, 0], 16), ([172, 16, 0, 0], 12), ([192, 0, 0, 0], 24),
        ([192, 0, 0, 170], 31), ([192, 0, 2, 0], 24), ([192, 168, 0, 0], 16), ([198, 18, 0, 0], 15), ([198, 51, 100, 0], 24), ([203, 0, 113, 0], 24),
        ([240, 0, 0, 0], 4), ([255, 255, 255, 255], 32)];
    let except = [([192, 0, 0, 9], 32), ([192, 0, 0, 10], 32)];
    let is_private = private.iter().any(|&(a, l)| net(a, l)) && !except.iter().any(|&(a, l)| net(a, l));
    !net([100, 64, 0, 0], 10) && !is_private
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_home_named_in_the_history_is_public() {
        let said = "Compose now pulls ghcr.io/somebody/finstats instead of building.\nSee https://github.com/Other-One/finstats, then github.com:finstats/finstats.git";
        assert_eq!(homes(said), BTreeSet::from(["somebody".to_string(), "other-one".to_string(), "finstats".to_string()]));
        assert!(homes("somebody/finstats on its own is no home").is_empty());
    }

    #[test]
    fn global_is_what_python_says() {
        // Each answer taken from python3.14 -c "import ipaddress; print(ipaddress.ip_address(x).is_global)".
        for (ip, want) in [("8.8.8.8", true), ("192.168.1.23", false), ("203.0.113.7", false), ("100.64.1.1", false), ("192.0.0.9", true),
            ("224.0.0.1", true), ("10.1.2.3", false), ("2001:db8::1", false), ("2a00:1450::1", true), ("::ffff:8.8.8.8", true),
            ("::ffff:192.168.1.1", false), ("fe80::1", false), ("2001:20::1", true)] {
            assert_eq!(is_global(ip.parse().unwrap()), want, "{ip}");
        }
    }
}
