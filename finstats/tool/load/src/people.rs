//! N people using the web app at once, for the capacity stages: each a loop of the dashboard's own
//! requests, one after another over a kept-alive connection, for a fixed time.
//!
//!   qa-load http <base> <session token> <people> <seconds> <path> [<path> …]
//!
//! Prints one JSON line: requests, per second, latency percentiles, and failures (5xx, or no answer at
//! all within 30 s).
use serde_json::json;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Default)]
struct Results {
    /// Milliseconds each answered request took, to the last byte.
    took: Vec<f64>,
    failed: u64,
    first_error: String,
}

impl Results {
    fn fail(&mut self, why: String) {
        self.failed += 1;
        if self.first_error.is_empty() {
            self.first_error = why;
        }
    }
}

/// One request read through to its last byte: how long it took and its status, or why there was no answer.
async fn ask(http: &reqwest::Client, url: &str, token: &str) -> Result<(f64, u16), String> {
    let t0 = Instant::now();
    let res = http.get(url).header("Cookie", format!("finstats_session={token}")).header("Accept", "application/json").send().await.map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    res.bytes().await.map_err(|e| e.to_string())?;
    Ok((t0.elapsed().as_secs_f64() * 1000.0, status))
}

pub async fn run(base: &str, token: &str, people: usize, seconds: u64, paths: &[String]) -> Result<(), String> {
    if paths.is_empty() {
        return Err("no paths to ask for".into());
    }
    let http = reqwest::Client::builder()
        .pool_max_idle_per_host(people)
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let until = Instant::now() + Duration::from_secs(seconds);
    let results = Arc::new(Mutex::new(Results::default()));
    let paths: Arc<[String]> = paths.into();
    let mut everyone = tokio::task::JoinSet::new();
    for n in 0..people {
        let (http, results, paths, base, token) = (http.clone(), results.clone(), paths.clone(), base.to_string(), token.to_string());
        // Person n starts n pages into the list, so the same page is not asked for by everybody at once.
        everyone.spawn(async move {
            for path in paths.iter().cycle().skip(n % paths.len()) {
                if Instant::now() >= until {
                    break;
                }
                let answer = ask(&http, &format!("{base}{path}"), &token).await;
                let mut r = results.lock().expect("the results");
                match answer {
                    Ok((ms, status)) => {
                        r.took.push(ms);
                        if status >= 500 {
                            r.fail(format!("{path} → {status}"));
                        }
                    }
                    Err(why) => r.fail(format!("{path}: {why}")),
                }
            }
        });
    }
    everyone.join_all().await;

    let mut r = results.lock().expect("the results");
    r.took.sort_by(f64::total_cmp);
    let at = |q: f64| -> Option<u64> {
        let i = ((r.took.len() as f64 * q) as usize).min(r.took.len().checked_sub(1)?);
        Some(r.took[i].round() as u64)
    };
    println!("{}", json!({
        "people": people, "requests": r.took.len(), "per_s": (r.took.len() as f64 / seconds as f64).round() as u64,
        "p50_ms": at(0.5), "p95_ms": at(0.95), "p99_ms": at(0.99), "max_ms": r.took.last().map(|m| m.round() as u64),
        "failed": r.failed, "first_error": r.first_error,
    }));
    Ok(())
}
