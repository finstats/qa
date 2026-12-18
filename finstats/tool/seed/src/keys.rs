//! A few API keys of different kinds, so Settings → API and MCP is shown as somebody's who uses it, and so that every state
//! a key can be in stands there to be looked at: used today, not started, run out, and one whose maker lost a permission.
//! No secret is known for any of them: what is stored is a hash of words nobody sends.

use crate::{Result, library, now, open_db};
use rusqlite::params;
use sha2::{Digest, Sha256};
use std::fmt::Write;
use std::path::Path;

const DAY: i64 = 86_400;

struct Key {
    name: &'static str,
    owner: &'static str,
    permissions: &'static [&'static str],
    everyone: bool,
    ip_allow: &'static [&'static str],
    /// Days ago.
    made: i64,
    /// Seconds ago, and from where.
    used: Option<(i64, &'static str)>,
    /// Days ahead, behind when negative.
    starts: Option<i64>,
    ends: Option<i64>,
}

const KEYS: [Key; 6] = [
    Key { name: "Grafana", owner: "sam", permissions: &["now_playing:read", "statistics:read", "server:read"], everyone: true, ip_allow: &[], made: 160, used: Some((600, "192.168.1.55")), starts: None, ends: None },
    Key { name: "Old laptop script", owner: "alex", permissions: &["activity:read", "library:read"], everyone: false, ip_allow: &[], made: 400, used: Some((31 * DAY, "192.168.1.33")), starts: None, ends: Some(-4) },
    Key { name: "Nightly backup", owner: "alex", permissions: &["tasks:read", "backups:edit"], everyone: true, ip_allow: &["192.168.1.20"], made: 1, used: None, starts: Some(5), ends: Some(370) },
    Key {
        name: "Phone calendar", owner: "alex", permissions: &["calendar:read"], everyone: false, ip_allow: &[], made: 210, used: Some((3 * 3600, "203.0.113.41")), starts: None, ends: None,
    },
    Key {
        name: "Claude at my desk", owner: "alex",
        permissions: &["now_playing:read", "activity:read", "statistics:read", "recap:read", "library:read", "upcoming:read", "requests:read", "watchlist:edit"],
        everyone: false, ip_allow: &[], made: 15, used: Some((2 * DAY, "192.168.1.12")), starts: None, ends: Some(350),
    },
    Key {
        name: "Kitchen dashboard", owner: "alex", permissions: &["now_playing:read", "statistics:read", "library:read", "upcoming:read"], everyone: true, ip_allow: &["192.168.1.0/24"], made: 40,
        used: Some((90, "192.168.1.40")), starts: None, ends: Some(41),
    },
];

fn json(words: &[&str]) -> String {
    format!("[{}]", words.iter().map(|w| format!("\"{w}\"")).collect::<Vec<_>>().join(","))
}

pub fn run(data: &Path) -> Result {
    let mut db = open_db(data)?;
    let tx = db.transaction()?;
    let now = now();
    let users = library::users(&tx)?;
    for k in &KEYS {
        let owner = users.get(k.owner).ok_or_else(|| format!("nobody is called {}", k.owner))?;
        let hash = Sha256::digest(format!("no secret opens {}", k.name)).iter().fold(String::new(), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        });
        tx.execute(
            "insert into api_keys(token_hash, user_id, name, permissions, everyone, ip_allow, created_at, starts_at, expires_at, last_used_at, last_used_ip) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                hash, owner, k.name, json(k.permissions), k.everyone, json(k.ip_allow), now - k.made * DAY,
                k.starts.map(|d| now + d * DAY), k.ends.map(|d| now + d * DAY), k.used.map(|(ago, _)| now - ago), k.used.map(|(_, ip)| ip),
            ],
        )?;
    }
    tx.commit()?;
    println!("keys: {}", KEYS.map(|k| k.name).join(", "));
    Ok(())
}
