//! Places for the Security page, all invented: documentation addresses (RFC 5737) pinned to real cities.
//!
//! usage: qa-seed geo <data dir>     (after the instance's database exists, before finstats starts)
//!
//! finstats only looks an address up when `ip_locations` has no row for it, so rows written here win over the
//! real database file, which is copied in next to them only so that the page has a database to name.
//!
//! The database file comes from `qa/.cache/geoip`, found from where this binary sits (or `QA_DIR`).

use crate::library::PLANTED;
use crate::{Result, now, open_db, qa_dir};
use rusqlite::types::Value;
use rusqlite::{OptionalExtension, Transaction, params, params_from_iter};
use std::path::Path;

const H: i64 = 3600;
const D: i64 = 86400;

/// (cc, country, region, city, lat, lon)
type Place = (&'static str, &'static str, Option<&'static str>, &'static str, f64, f64);

/// ip: place
const PLACES: &[(&str, Place)] = &[
    ("203.0.113.7", ("GB", "United Kingdom", Some("England"), "London", 51.5074, -0.1278)), // the home network's public address
    ("203.0.113.98", ("GB", "United Kingdom", Some("England"), "Manchester", 53.4808, -2.2426)),
    ("203.0.113.41", ("GB", "United Kingdom", Some("Scotland"), "Edinburgh", 55.9533, -3.1883)),
    ("198.51.100.7", ("NO", "Norway", Some("Oslo"), "Oslo", 59.9139, 10.7522)),
    ("198.51.100.200", ("GB", "United Kingdom", Some("England"), "Bristol", 51.4545, -2.5879)),
    ("198.51.100.61", ("FR", "France", Some("Île-de-France"), "Paris", 48.8566, 2.3522)),
    ("198.51.100.77", ("US", "United States", Some("New York"), "New York", 40.7128, -74.0060)),
    ("198.51.100.90", ("ES", "Spain", Some("Catalonia"), "Barcelona", 41.3874, 2.1686)),
    ("198.51.100.120", ("DE", "Germany", Some("Berlin"), "Berlin", 52.52, 13.405)),
    ("192.0.2.14", ("BR", "Brazil", Some("São Paulo"), "São Paulo", -23.5505, -46.6333)),
    ("192.0.2.33", ("RU", "Russia", Some("Moscow"), "Moscow", 55.7558, 37.6173)),
    ("192.0.2.58", ("CN", "China", Some("Beijing"), "Beijing", 39.9042, 116.4074)),
    ("192.0.2.71", ("NL", "Netherlands", Some("North Holland"), "Amsterdam", 52.3676, 4.9041)),
    ("192.0.2.99", ("SG", "Singapore", None, "Singapore", 1.3521, 103.8198)),
];

struct Seeder<'a> {
    db: &'a Transaction<'a>,
    cols: Vec<String>,
    eid: i64,
    /// How many plays have been copied so far: each copy takes the next of a person's recent plays.
    copies: i64,
}

impl Seeder<'_> {
    /// Copy one of this person's plays to another time and address.
    ///
    /// Only a play of the imported demo history, never one another seeder planted to be about
    /// something, and the same one whenever the suite runs. The Python picked it by `start % 40`,
    /// so by the clock, from every play the person had: at 42 of 87 times of day it copied a planted
    /// one, and copying "Broken Reel" into a 50-minute play took it off the list of files that never
    /// play: the checks about planted plays passed or failed with the hour they were run at.
    fn play_like(&mut self, user: &str, ip: &str, start: i64, minutes: i64, local: bool) -> Result {
        let sql = format!(
            "SELECT {} FROM playbacks WHERE user_name = ? AND source = 'jellystat' AND source_id NOT LIKE ? || '%' ORDER BY id DESC LIMIT 1 OFFSET ?",
            self.cols.join(", ")
        );
        let mut row: Vec<Value> = self.db.query_row(&sql, params![user, PLANTED, self.copies], |r| (0..self.cols.len()).map(|i| r.get::<_, Value>(i)).collect())?;
        for (col, v) in [("started_at", Value::Integer(start)), ("ended_at", Value::Integer(start + minutes * 60)), ("duration_s", Value::Integer(minutes * 60)),
            ("remote_ip", Value::Text(ip.into())), ("is_local", Value::Integer(local.into())), ("active", Value::Integer(0)), ("source", Value::Text("live".into()))]
        {
            if let Some(i) = self.cols.iter().position(|c| c == col) {
                row[i] = v;
            }
        }
        let sql = format!("INSERT INTO playbacks({}) VALUES ({})", self.cols.join(", "), vec!["?"; self.cols.len()].join(", "));
        self.db.execute(&sql, params_from_iter(row))?;
        self.copies += 1;
        Ok(())
    }

    fn event(&mut self, kind: &str, name: &str, ip: &str, at: i64, user: Option<&str>) -> Result {
        self.db.execute(
            "INSERT INTO server_events(id, date, name, short_overview, type, severity, user_id, remote_ip) VALUES (?,?,?,?,?,?,?,?)",
            params![self.eid, at, name, format!("IP address: {ip}"), kind, if kind != "AuthenticationFailed" { "Information" } else { "Error" }, user, ip],
        )?;
        self.eid += 1;
        Ok(())
    }
}

pub fn run(data: &Path) -> Result {
    let mut db = open_db(data)?;
    let tx = db.transaction()?;
    let now = now();
    for (ip, (cc, country, region, city, lat, lon)) in PLACES {
        tx.execute(
            "INSERT OR REPLACE INTO ip_locations(ip, country_code, country, region, city, latitude, longitude, looked_up_at) VALUES (?,?,?,?,?,?,?,?)",
            params![ip, cc, country, region, city, lat, lon, now],
        )?;
    }
    tx.execute("INSERT OR REPLACE INTO home_addresses(ip, source, first_seen, last_seen) VALUES ('203.0.113.7', 'lookup', ?, ?)", params![now - 300 * D, now])?;

    // `{name: uid for uid, name in ...}`: a name seen twice keeps its first place and its last id, as a dict does.
    let mut users: Vec<(String, String)> = Vec::new();
    for pair in tx.prepare("SELECT user_id, MAX(user_name) FROM playbacks GROUP BY user_id")?.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (uid, name) = pair?;
        match users.iter_mut().find(|(n, _)| *n == name) {
            Some(slot) => slot.1 = uid,
            None => users.push((name, uid)),
        }
    }
    let cols: Vec<String> = tx.prepare("PRAGMA table_info(playbacks)")?.query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?.into_iter().filter(|c| !["id", "source_id", "group_id"].contains(&c.as_str())).collect();
    let eid: i64 = tx.query_row("SELECT COALESCE(MAX(id), 0) FROM server_events", [], |r| r.get(0))?;
    let mut s = Seeder { db: &tx, cols, eid: eid + 1, copies: 0 };

    for (i, (name, uid)) in users.iter().enumerate() {
        let ip: Option<String> = tx.query_row("SELECT remote_ip FROM playbacks WHERE user_id = ? AND is_local = 0 GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1", [uid], |r| r.get(0)).optional()?.flatten();
        let ip = ip.as_deref().unwrap_or("192.168.1.23");
        for k in 0..4i64 {
            s.event("AuthenticationSucceeded", &format!("{name} successfully authenticated"), ip, now - (k * 6 + i as i64) * D, Some(uid))?;
        }
    }
    let mut names: Vec<&str> = users.iter().map(|(n, _)| n.as_str()).collect();
    names.sort();
    if names.len() < 3 {
        return Err("fewer than three people have plays to travel with".into());
    }
    let (traveller, holiday, commuter) = (names[0], names[1], names[2]);
    // Holidays: a week in Barcelona and a few evenings in Paris, reached at believable speeds.
    for d in 0..7 {
        s.play_like(holiday, "198.51.100.90", now - (20 - d) * D, 50, false)?;
    }
    for d in 0..3 {
        s.play_like(commuter, "198.51.100.61", now - (9 - d) * D, 45, false)?;
    }
    s.play_like(commuter, "198.51.100.120", now - 4 * D, 40, false)?;
    // Not believable: at home in the evening, in New York twenty minutes later.
    let home_ip: String = tx.query_row("SELECT remote_ip FROM playbacks WHERE is_local = 1 LIMIT 1", [], |r| r.get(0))?;
    s.play_like(traveller, &home_ip, now - 2 * D, 60, true)?;
    s.play_like(traveller, "198.51.100.77", now - 2 * D + 80 * 60, 35, false)?;
    // And two places at once.
    s.play_like(holiday, "198.51.100.7", now - 6 * H, 90, false)?;
    s.play_like(holiday, "192.0.2.71", now - 5 * H, 30, false)?;

    for (ip, tries, who) in [("192.0.2.14", 9, "admin"), ("192.0.2.33", 23, "root"), ("192.0.2.58", 14, "jellyfin"), ("192.0.2.99", 3, "alex")] {
        for k in 0..tries {
            s.event("AuthenticationFailed", &format!("Failed login attempt from {who}"), ip, now - k * 7 * H - 1800, None)?;
        }
    }
    let (traveller, holiday, commuter) = (traveller.to_string(), holiday.to_string(), commuter.to_string());
    drop(s);
    tx.commit()?;

    let cached = qa_dir().join(".cache").join("geoip");
    let mut files: Vec<std::path::PathBuf> = std::fs::read_dir(&cached)
        .map(|d| d.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|x| x == "mmdb")).collect())
        .unwrap_or_default();
    files.sort();
    match files.last() {
        Some(newest) => {
            std::fs::create_dir_all(data.join("geoip"))?;
            std::fs::copy(newest, data.join("geoip").join(newest.file_name().unwrap()))?;
        }
        None => eprintln!("qa-seed geo: no database in qa/.cache/geoip; the Security page will show its empty state"),
    }
    println!("geo: {} places, travel for {traveller}, {holiday}, {commuter}", PLACES.len());
    Ok(())
}
