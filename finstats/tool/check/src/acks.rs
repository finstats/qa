//! `qa-check acks <ack file> <db> <user id>`: after a kill -9 in the middle of a storm of writes
//! (`qa-load storm`), is every write finstats acknowledged still there?
//!
//! Answers `ok <n>` (n acknowledgements, all kept) or one line per write that was lost:
//! - a key acknowledged as made must exist unless it was being revoked (a revoked key's row goes), and one
//!   acknowledged as revoked must not be live again;
//! - an episode's seen mark must be what its worker's last acknowledged write said, or what the write
//!   it was still waiting on said, since that one may have landed before the kill;
//! - `merge_window_s` must be a value somebody wrote (or the default, or none at all).
use crate::Outcome;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub fn judge(ack_file: &str, db: &str, user: &str) -> Outcome {
    let text = std::fs::read_to_string(ack_file).map_err(|e| format!("{ack_file}: {e}"))?;
    let acks: Vec<Value> = text.lines().filter(|l| !l.is_empty()).map(serde_json::from_str).collect::<Result<_, _>>().map_err(|e| format!("{ack_file}: {e}"))?;
    let c = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| format!("{db}: {e}"))?;
    let lost = lost(&acks, &c, user).map_err(|e| format!("{db}: {e}"))?;
    if lost.is_empty() {
        Ok(format!("ok {}", acks.iter().filter(|a| a["state"] == "ok").count()))
    } else {
        Ok(lost.join("\n"))
    }
}

/// The acknowledgements of one kind of write.
fn of<'a>(acks: &'a [Value], kind: &'a str) -> impl Iterator<Item = &'a Value> {
    acks.iter().filter(move |a| a["kind"] == kind)
}

fn lost(acks: &[Value], c: &Connection, user: &str) -> rusqlite::Result<Vec<String>> {
    let mut out = Vec::new();

    for key in of(acks, "key").filter(|a| a["state"] == "ok") {
        let id = key["id"].as_i64().unwrap_or_default();
        let live: Option<bool> = c.query_row("select revoked_at is null from api_keys where id = ?", [id], |r| r.get(0)).optional()?;
        let revoked = of(acks, "revoke").any(|r| r["id"] == key["id"] && r["state"] == "ok");
        let revoking = of(acks, "revoke").any(|r| r["id"] == key["id"]);
        match live {
            None if revoking => {}
            None => out.push(format!("key {id} was acknowledged and is gone")),
            Some(true) if revoked => out.push(format!("key {id} was acknowledged revoked and is live again")),
            Some(_) => {}
        }
    }

    let mut by_worker: BTreeMap<i64, Vec<&Value>> = BTreeMap::new();
    for a in of(acks, "seen") {
        by_worker.entry(a["w"].as_i64().unwrap_or_default()).or_default().push(a);
    }
    for (worker, marks) in by_worker {
        let Some(last_ok) = marks.iter().rev().find(|a| a["state"] == "ok") else { continue };
        let last_sent = marks.last().expect("a worker with a mark has a last one");
        let item = last_ok["item"].as_str().unwrap_or_default();
        let now: bool = c.query_row("select count(*) = 1 from manual_seen where user_id = ? and item_id = ?", [user, item], |r| r.get(0))?;
        let (said, waiting) = (last_ok["seen"].as_bool(), last_sent["seen"].as_bool());
        if Some(now) != said && Some(now) != waiting {
            out.push(format!("worker {worker}: {item} is {}seen, but the last acknowledged write said {}", if now { "" } else { "not " }, said.unwrap_or_default()));
        }
    }

    let written: BTreeSet<i64> = of(acks, "setting").filter_map(|a| a["v"].as_i64()).map(|v| v % 86400).collect();
    let window: Option<i64> = c.query_row("select json_extract(value, '$.merge_window_s') from settings where key = 'settings'", [], |r| r.get(0)).optional()?.flatten();
    let window = window.unwrap_or(0);
    if !written.is_empty() && !written.contains(&window) && window != 600 && window != 0 {
        out.push(format!("merge_window_s is {window}, a value nobody wrote"));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "create table api_keys(id integer primary key, revoked_at integer);
             create table manual_seen(user_id text, item_id text);
             create table settings(key text, value text);
             insert into api_keys values (1, null), (2, 1700000000), (3, null);
             insert into manual_seen values ('alex', 'ep1');
             insert into settings values ('settings', '{\"merge_window_s\": 7005}');",
        )
        .unwrap();
        c
    }

    #[test]
    fn every_kind_of_lost_write_is_named() {
        let acks = [
            json!({"w": 1, "kind": "key", "id": 1, "state": "ok"}),
            json!({"w": 1, "kind": "key", "id": 2, "state": "ok"}),
            json!({"w": 1, "kind": "revoke", "id": 2, "state": "ok"}),
            json!({"w": 1, "kind": "key", "id": 3, "state": "ok"}),
            json!({"w": 1, "kind": "revoke", "id": 3, "state": "ok"}), // revoked, yet live
            json!({"w": 1, "kind": "key", "id": 9, "state": "ok"}),    // gone
            // A revoked key's row goes (finstats 2.3), and one whose revoke was still on its way may have gone too.
            json!({"w": 1, "kind": "key", "id": 10, "state": "ok"}),
            json!({"w": 1, "kind": "revoke", "id": 10, "state": "sent"}),
            json!({"w": 1, "kind": "revoke", "id": 10, "state": "ok"}),
            json!({"w": 1, "kind": "key", "id": 11, "state": "ok"}),
            json!({"w": 1, "kind": "revoke", "id": 11, "state": "sent"}),
            json!({"w": 2, "kind": "seen", "item": "ep1", "seen": false, "state": "sent"}),
            json!({"w": 2, "kind": "seen", "item": "ep1", "seen": false, "state": "ok"}), // yet it is seen
            json!({"w": 0, "kind": "setting", "v": 7000, "state": "sent"}),
        ];
        let out = lost(&acks, &db(), "alex").unwrap();
        assert_eq!(out, [
            "key 3 was acknowledged revoked and is live again",
            "key 9 was acknowledged and is gone",
            "worker 2: ep1 is seen, but the last acknowledged write said false",
            "merge_window_s is 7005, a value nobody wrote",
        ]);
    }

    #[test]
    fn the_write_still_waited_on_may_have_landed() {
        let acks = [
            json!({"w": 2, "kind": "seen", "item": "ep1", "seen": false, "state": "ok"}),
            json!({"w": 2, "kind": "seen", "item": "ep1", "seen": true, "state": "sent"}),
            json!({"w": 0, "kind": "setting", "v": 7005, "state": "ok"}),
        ];
        assert!(lost(&acks, &db(), "alex").unwrap().is_empty());
    }
}
