//! Many clients at once against one finstats, for checks/torture.sh: reads that are heavy, and writes
//! whose every acknowledgement is written down, so that after a kill -9 the stage can ask whether each
//! write finstats said it had made is still there (`qa-check acks`).
//!
//!   qa-load storm <base> <session token> <seconds> <ack file> <episode ids, comma-separated>
//!
//! Prints one JSON line when it stops: how many requests, how many answered 5xx, how many could not
//! connect, and the first few 5xx.
use serde_json::{Value, json};
use std::fs::File;
use std::io::Write;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const HEAVY: &[&str] = &["/api/stats/overview?days=0", "/api/stats/insights?days=0", "/api/stats/heatmap?days=0", "/api/stats/top?kind=series&days=0",
    "/api/activity?days=0&per_page=100&page=3", "/api/recap?year=last12", "/api/library/insights", "/api/users", "/api/summary", "/api/search?q=the"];
const WRITERS: usize = 9;
const READERS: usize = 12;

#[derive(Default)]
struct Tally {
    requests: u64,
    server_errors: u64,
    refused: u64,
    errors: Vec<String>,
}

struct Storm {
    http: reqwest::Client,
    base: String,
    token: String,
    until: Instant,
    /// Appended to line by line, unbuffered: an acknowledgement is on disk before the next request goes out.
    acks: Mutex<File>,
    tally: Mutex<Tally>,
}

impl Storm {
    fn running(&self) -> bool {
        Instant::now() < self.until
    }

    fn ack(&self, line: Value) {
        let mut f = self.acks.lock().expect("the ack file");
        let _ = writeln!(f, "{line}");
    }

    /// One request; answers its status (0 when it could not connect) and its body when that is JSON.
    async fn send(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> (u16, Value) {
        self.tally.lock().expect("the tally").requests += 1;
        let mut req = self.http.request(method.clone(), format!("{}{path}", self.base))
            .header("Cookie", format!("finstats_session={}", self.token))
            .header("Origin", &self.base)
            .header("Content-Type", "application/json");
        if let Some(b) = body {
            req = req.body(b.to_string());
        }
        let Ok(res) = req.send().await else {
            self.tally.lock().expect("the tally").refused += 1;
            return (0, Value::Null);
        };
        let status = res.status().as_u16();
        let text = res.text().await.unwrap_or_default();
        if status >= 500 {
            let mut t = self.tally.lock().expect("the tally");
            t.server_errors += 1;
            if t.errors.len() < 5 {
                t.errors.push(format!("{method} {path} → {status} {}", text.chars().take(120).collect::<String>()));
            }
        }
        (status, serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    /// Each writer owns one episode and one kind of write, so the final state of what it touched is
    /// decidable from its own acknowledgements alone: the last one it was told had happened, or the one
    /// it was waiting on.
    async fn writer(&self, n: usize, episode: &str) {
        use reqwest::Method;
        let mut seen = false;
        let mut i = 0;
        while self.running() {
            match n % 3 {
                0 => {
                    let v = n * 1000 + i;
                    self.ack(json!({"w": n, "kind": "setting", "v": v, "state": "sent"}));
                    let (status, _) = self.send(Method::PUT, "/api/settings", Some(json!({"merge_window_s": v % 86400}))).await;
                    if status == 200 {
                        self.ack(json!({"w": n, "kind": "setting", "v": v % 86400, "state": "ok"}));
                    }
                }
                1 => {
                    let (status, made) = self.send(Method::POST, "/api/keys", Some(json!({"name": format!("storm {n}-{i}"), "scope": "full"}))).await;
                    if let (201, Some(id)) = (status, made["id"].as_i64()) {
                        self.ack(json!({"w": n, "kind": "key", "id": id, "state": "ok"}));
                        self.ack(json!({"w": n, "kind": "revoke", "id": id, "state": "sent"}));
                        if self.send(Method::DELETE, &format!("/api/keys/{id}"), None).await.0 == 200 {
                            self.ack(json!({"w": n, "kind": "revoke", "id": id, "state": "ok"}));
                        }
                    }
                }
                _ => {
                    seen = !seen;
                    self.ack(json!({"w": n, "kind": "seen", "item": episode, "seen": seen, "state": "sent"}));
                    if self.send(Method::POST, "/api/me/seen", Some(json!({"item_ids": [episode], "seen": seen}))).await.0 == 200 {
                        self.ack(json!({"w": n, "kind": "seen", "item": episode, "seen": seen, "state": "ok"}));
                    }
                }
            }
            i += 1;
        }
    }

    async fn reader(&self) {
        for path in HEAVY.iter().cycle() {
            if !self.running() {
                break;
            }
            self.send(reqwest::Method::GET, path, None).await;
        }
    }
}

pub async fn run(base: &str, token: &str, seconds: u64, ack_file: &str, episodes: &str) -> Result<(), String> {
    let episodes: Vec<String> = episodes.split(',').filter(|e| !e.is_empty()).map(String::from).collect();
    if episodes.is_empty() {
        return Err("no episodes to mark".into());
    }
    let storm = Arc::new(Storm {
        http: reqwest::Client::new(),
        base: base.to_string(),
        token: token.to_string(),
        until: Instant::now() + Duration::from_secs(seconds),
        acks: Mutex::new(File::create(ack_file).map_err(|e| format!("{ack_file}: {e}"))?),
        tally: Mutex::default(),
    });
    let mut clients = tokio::task::JoinSet::new();
    for n in 0..WRITERS {
        let (storm, episode) = (storm.clone(), episodes[n % episodes.len()].clone());
        clients.spawn(async move { storm.writer(n, &episode).await });
    }
    for _ in 0..READERS {
        let storm = storm.clone();
        clients.spawn(async move { storm.reader().await });
    }
    clients.join_all().await;
    let t = storm.tally.lock().expect("the tally");
    println!("{}", json!({"requests": t.requests, "server_errors": t.server_errors, "refused": t.refused, "errors": t.errors}));
    Ok(())
}
