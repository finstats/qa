//! Readings of one answer each, for the shell stages: what their inline `python3 -c` blocks were.
//! Each reads the JSON on stdin and prints one line; a rule that does not hold exits 1 with why.
use crate::Outcome;
use crate::json::stdin as stdin_json;
use serde_json::Value;
use std::collections::BTreeSet;

/// `task <id>` over /api/tasks: "<state> <error>" of that task (the error empty when there is none),
/// `none` when there is no such task, `unreadable` when the answer is not a task list.
pub fn task(id: &str) -> Outcome {
    Ok(stdin_json().map_or_else(|_| "unreadable".into(), |d| task_in(&d, id)))
}
fn task_in(d: &Value, id: &str) -> String {
    let Some(tasks) = d["tasks"].as_array() else { return "unreadable".into() };
    match tasks.iter().find(|t| t["id"] == id) {
        Some(t) => format!("{} {}", t["state"].as_str().unwrap_or_default(), t["error"].as_str().unwrap_or_default()),
        None => "none".into(),
    }
}

/// `backups <names|first|count>` over /api/backups: every backup's name (space-separated), the newest
/// one's, or how many there are. An answer that is not a list of backups is no names and a count of `?`.
pub fn backups(what: &str) -> Outcome {
    let listed = stdin_json().ok().and_then(|d| d["backups"].as_array().cloned());
    let names = || listed.iter().flatten().filter_map(|b| b["name"].as_str().map(String::from));
    match what {
        "names" => Ok(names().collect::<Vec<_>>().join(" ")),
        "first" => Ok(names().next().unwrap_or_default()),
        "count" => Ok(listed.as_ref().map_or("?".into(), |l| l.len().to_string())),
        other => Err(format!("backups: names, first or count, not {other}")),
    }
}

/// `recap-chapter` over /api/recap: the first chapter of the year's story that has cards, or nothing.
pub fn recap_chapter() -> Outcome {
    Ok(stdin_json().ok().and_then(|d| d["story"][0].as_str().map(String::from)).unwrap_or_default())
}

/// `requests` over the pretend Jellyfin's /qa/requests: "<every request> <reads of the sessions>".
pub fn requests() -> Outcome {
    let d = stdin_json()?;
    let sessions = d["requests"].as_array().into_iter().flatten().filter(|r| r.as_str().is_some_and(|r| r.contains(" /Sessions"))).count();
    Ok(format!("{} {sessions}", d["total"]))
}

/// `gaps` over the pretend Jellyfin's /qa/crowd-reads (the moments, in ms, finstats read the sessions):
/// "<median> <longest> <reads>", the gaps in seconds; `- - 0` when there are none.
pub fn gaps() -> Outcome {
    let reads: Vec<f64> = stdin_json()?.as_array().into_iter().flatten().filter_map(Value::as_f64).collect();
    Ok(gaps_of(&reads))
}
fn gaps_of(reads: &[f64]) -> String {
    let mut gaps: Vec<f64> = reads.windows(2).map(|w| (w[1] - w[0]) / 1000.0).collect();
    gaps.sort_by(f64::total_cmp);
    match gaps.last() {
        Some(longest) => format!("{:.2} {longest:.2} {}", gaps[gaps.len() / 2], reads.len()),
        None => "- - 0".into(),
    }
}

/// `count`: how many entries the array on stdin has.
pub fn count() -> Outcome {
    stdin_json()?.as_array().map(|a| a.len().to_string()).ok_or_else(|| "not an array".into())
}

/// A shell value as JSON: a number when it reads as a finite one, a string otherwise (`-`, `yes`, ``).
fn field(value: &str) -> Value {
    match value.trim().parse::<f64>() {
        Ok(n) if n.is_finite() && !value.trim().is_empty() => {
            if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 { Value::from(n as i64) } else { Value::from(n) }
        }
        _ => Value::from(value),
    }
}

fn pairs(into: &mut serde_json::Map<String, Value>, args: &[&str]) -> Result<(), String> {
    for a in args {
        let (k, v) = a.split_once('=').ok_or_else(|| format!("not key=value: {a}"))?;
        into.insert(k.to_string(), field(v));
    }
    Ok(())
}

/// `record k=v…`: one JSON line of the pairs, numbers as numbers.
pub fn record(args: &[&str]) -> Outcome {
    let mut o = serde_json::Map::new();
    pairs(&mut o, args)?;
    Ok(Value::Object(o).to_string())
}

/// `extend k=v…`: the JSON object on stdin with the pairs added, as one line.
pub fn extend(args: &[&str]) -> Outcome {
    let Value::Object(mut o) = stdin_json()? else { return Err("not an object".into()) };
    pairs(&mut o, args)?;
    Ok(Value::Object(o).to_string())
}

/// `compact`: the JSON on stdin as one line.
pub fn compact() -> Outcome {
    Ok(stdin_json()?.to_string())
}

/// `load-row` over a `qa-load http` line with `cpu_pct` and `rss_mb` added: one row of the capacity
/// stage's people table, the columns right-aligned (7 wide, then 8).
pub fn load_row() -> Outcome {
    Ok(load_row_of(&stdin_json()?))
}
fn load_row_of(d: &Value) -> String {
    const COLUMNS: [&str; 9] = ["people", "requests", "per_s", "p50_ms", "p95_ms", "p99_ms", "failed", "cpu_pct", "rss_mb"];
    let cells: Vec<String> = COLUMNS.iter().enumerate().map(|(i, k)| {
        let v = match &d[k] { Value::String(s) => s.clone(), Value::Null if d.get(k).is_none() => "undefined".into(), other => other.to_string() };
        format!("{v:>w$}", w = if i == 0 { 7 } else { 8 })
    }).collect();
    format!("  {}", cells.join(" "))
}

/// `heatmap-hour` over /api/stats/heatmap: the first hour of the week that has a play in it.
pub fn heatmap_hour() -> Outcome {
    heatmap_hour_in(&stdin_json()?)
}
fn heatmap_hour_in(d: &Value) -> Outcome {
    d["plays"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|row| row.as_array().into_iter().flatten().enumerate())
        .find(|(_, n)| n.as_f64().is_some_and(|n| n != 0.0))
        .map(|(h, _)| h.to_string())
        .ok_or_else(|| "no hour has a play".to_string())
}

/// `status-shape` over an unconfigured /api/status. It is answered to anyone: the promise is that it
/// is shape only: nothing in it is a name, a title or a count of anything that happened.
pub fn status_shape() -> Outcome {
    status_shape_in(&stdin_json()?)
}
fn status_shape_in(d: &Value) -> Outcome {
    const ALLOWED: &[&str] = &["configured", "version", "server_name", "session_mode", "socket_connected", "socket_subscribed", "poll_interval_s", "sessions_requests_last_min", "mode_since"];
    let keys: BTreeSet<&str> = d.as_object().ok_or("not an object")?.keys().map(String::as_str).collect();
    let extra: Vec<&str> = keys.into_iter().filter(|k| !ALLOWED.contains(k)).collect();
    if !extra.is_empty() {
        return Err(format!("unannounced keys: {extra:?}"));
    }
    if !d["server_name"].is_null() {
        return Err("a server name before there is a server".into());
    }
    Ok(String::new())
}

/// `logins-left` over the pretend Jellyfin's /qa/logins: how many sessions it handed out were never logged out.
pub fn logins_left() -> Outcome {
    Ok(logins_left_in(&stdin_json()?).to_string())
}
fn logins_left_in(d: &Value) -> usize {
    let out: Vec<&Value> = d["loggedOut"].as_array().into_iter().flatten().collect();
    d["handedOut"].as_array().into_iter().flatten().filter(|t| !out.contains(t)).count()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn each_reading_says_what_the_python_said() {
        let tasks = json!({"tasks": [{"id": "sync", "state": "ok"}, {"id": "users", "state": "error", "error": "Jellyfin is gone"}]});
        assert_eq!(task_in(&tasks, "sync"), "ok ");
        assert_eq!(task_in(&tasks, "users"), "error Jellyfin is gone");
        assert_eq!(task_in(&tasks, "nope"), "none");
        assert_eq!(task_in(&json!({"oops": 1}), "sync"), "unreadable");
        assert_eq!(gaps_of(&[1000.0, 2000.0, 4500.0, 5000.0]), "1.00 2.50 4");
        assert_eq!(gaps_of(&[1000.0]), "- - 0");
        assert_eq!([field("12"), field("1.5"), field("-"), field(""), field("yes")], [json!(12), json!(1.5), json!("-"), json!(""), json!("yes")]);
        let row = json!({"people": 10, "requests": 1200, "per_s": 60, "p50_ms": 12, "p95_ms": 40, "p99_ms": null, "failed": 0, "cpu_pct": 87.5});
        assert_eq!(load_row_of(&row), "       10     1200       60       12       40     null        0     87.5 undefined");
        assert_eq!(heatmap_hour_in(&json!({"plays": [[0, 0, 0], [0, 0, 2]]})).unwrap(), "2");
        assert!(heatmap_hour_in(&json!({"plays": [[0]]})).is_err());
        assert!(status_shape_in(&json!({"configured": false, "server_name": null})).is_ok());
        assert!(status_shape_in(&json!({"configured": false, "server_name": "Home"})).is_err());
        assert!(status_shape_in(&json!({"configured": false, "server_name": null, "plays": 3})).unwrap_err().contains("plays"));
        assert_eq!(logins_left_in(&json!({"handedOut": ["a", "b", "c"], "loggedOut": ["b"]})), 2);
    }
}
