//! What every mock shares: an HTTP/1.1 server (hyper, with upgrades, so a mock can take a socket over
//! and speak raw bytes on it), a request read whole, responses, compression, clocks, hashes, randomness
//! and the environment.
use bytes::Bytes;
use http_body_util::{BodyExt, Full, StreamBody, combinators::BoxBody};
use hyper::body::{Frame, Incoming};
use hyper::header::HeaderMap;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::Value;
use std::convert::Infallible;
use std::future::Future;
use std::io::Write as _;
use std::str::FromStr;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use url::Url;

pub type Body = BoxBody<Bytes, Infallible>;

pub const JSON: (&str, &str) = ("content-type", "application/json");

/// The mock's port on 127.0.0.1. A port somebody else holds is fatal: a stage must not talk to
/// whatever is there instead.
pub async fn bind(port: u16) -> TcpListener {
    TcpListener::bind(("127.0.0.1", port)).await.unwrap_or_else(|e| {
        eprintln!("qa-mock: cannot listen on 127.0.0.1:{port}: {e}");
        std::process::exit(1);
    })
}

/// Every connection on its own task, kept alive between requests, upgradable.
pub async fn serve<F, Fut>(listener: TcpListener, handler: F)
where
    F: Fn(Request<Incoming>) -> Fut + Clone + Send + Sync + 'static,
    Fut: Future<Output = Response<Body>> + Send + 'static,
{
    loop {
        let Ok((stream, _)) = listener.accept().await else { continue };
        let _ = stream.set_nodelay(true); // a pushed frame or a small answer goes out at once
        let handler = handler.clone();
        tokio::spawn(async move {
            let svc = service_fn(move |req| {
                let handler = handler.clone();
                async move { Ok::<_, Infallible>(handler(req).await) }
            });
            let _ = http1::Builder::new().timer(TokioTimer::new()).serve_connection(TokioIo::new(stream), svc).with_upgrades().await;
        });
    }
}

/// A request that asks to switch protocols: an Upgrade header, and a Connection header that names it.
pub fn is_upgrade<B>(req: &Request<B>) -> bool {
    req.headers().contains_key("upgrade")
        && req.headers().get_all("connection").iter().filter_map(|v| v.to_str().ok()).any(|v| v.split(',').any(|t| t.trim().eq_ignore_ascii_case("upgrade")))
}

/// The request target as a URL, dot segments resolved the way a web server resolves them.
pub fn url_of<B>(req: &Request<B>) -> Url {
    let base = Url::parse("http://x/").expect("a base URL");
    base.join(&target_of(req)).unwrap_or(base)
}

fn target_of<B>(req: &Request<B>) -> String {
    req.uri().path_and_query().map_or_else(|| req.uri().to_string(), |p| p.as_str().to_string())
}

/// One request, read whole.
pub struct Req {
    pub method: Method,
    /// The target exactly as it was sent: path and query.
    pub target: String,
    url: Url,
    headers: HeaderMap,
    body: Bytes,
}

impl Req {
    pub async fn read(req: Request<Incoming>) -> Req {
        let (target, url) = (target_of(&req), url_of(&req));
        let (parts, body) = req.into_parts();
        let body = body.collect().await.map(|c| c.to_bytes()).unwrap_or_default();
        Req { method: parts.method, target, url, headers: parts.headers, body }
    }

    pub fn path(&self) -> &str {
        self.url.path()
    }

    /// The query as sent, without its `?`; empty when there is none.
    pub fn query(&self) -> &str {
        self.url.query().unwrap_or_default()
    }

    /// A query parameter, decoded; the first when it is repeated.
    pub fn param(&self, k: &str) -> Option<String> {
        self.url.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned())
    }

    /// A query parameter that is set and not empty.
    pub fn given(&self, k: &str) -> Option<String> {
        self.param(k).filter(|v| !v.is_empty())
    }

    pub fn has(&self, k: &str) -> bool {
        self.url.query_pairs().any(|(n, _)| n == k)
    }

    /// A query parameter read as a number: `None` when it is absent or is not one of that type.
    pub fn number<T: FromStr>(&self, k: &str) -> Option<T> {
        self.param(k)?.parse().ok()
    }

    /// A query parameter that is `1`: how every `/qa/` switch is thrown.
    pub fn flag(&self, k: &str) -> bool {
        self.param(k).as_deref() == Some("1")
    }

    /// Every header as it arrived, name and value, for a check that must know everything that was sent.
    pub fn all_headers(&self) -> Vec<(String, String)> {
        self.headers.iter().map(|(k, v)| (k.as_str().to_string(), v.to_str().unwrap_or("<not text>").to_string())).collect()
    }

    /// A header's first value, when it is text.
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).and_then(|v| v.to_str().ok())
    }

    /// Whether Accept-Encoding names `coding`.
    fn accepts(&self, coding: Coding) -> bool {
        self.headers.get_all("accept-encoding").iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(','))
            .any(|t| t.split(';').next().unwrap_or_default().trim().eq_ignore_ascii_case(coding.name()))
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    /// The body as JSON; `None` when it is not JSON.
    pub fn json(&self) -> Option<Value> {
        serde_json::from_slice(&self.body).ok()
    }
}

/// A response: a status, headers in order, a body.
pub fn respond(status: u16, headers: &[(&str, &str)], body: impl Into<Bytes>) -> Response<Body> {
    with_headers(status, headers).body(Full::new(body.into()).boxed()).expect("a response the mock built itself")
}

/// A status and nothing else.
pub fn empty(status: u16) -> Response<Body> {
    respond(status, &[], Bytes::new())
}

pub fn json(status: u16, body: &Value) -> Response<Body> {
    respond(status, &[JSON], body.to_string())
}

/// A body written out a piece at a time, for as long as the sender keeps sending.
pub fn streamed(status: u16, headers: &[(&str, &str)], rx: mpsc::Receiver<Bytes>) -> Response<Body> {
    let pieces = futures_util::stream::unfold(rx, |mut rx| async move { rx.recv().await.map(|b| (Ok::<_, Infallible>(Frame::data(b)), rx)) });
    with_headers(status, headers).body(BodyExt::boxed(StreamBody::new(pieces))).expect("a response the mock built itself")
}

fn with_headers(status: u16, headers: &[(&str, &str)]) -> hyper::http::response::Builder {
    headers.iter().fold(Response::builder().status(status), |r, (k, v)| r.header(*k, *v))
}

/// A content coding a mock answers in when the caller asks for it.
#[derive(Clone, Copy)]
pub enum Coding {
    Gzip,
    Brotli,
}

impl Coding {
    fn name(self) -> &'static str {
        match self {
            Coding::Gzip => "gzip",
            Coding::Brotli => "br",
        }
    }

    fn encode(self, b: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        match self {
            Coding::Gzip => {
                let mut w = flate2::write::GzEncoder::new(&mut out, flate2::Compression::default());
                let _ = w.write_all(b);
                let _ = w.finish();
            }
            Coding::Brotli => {
                let mut w = brotli::CompressorWriter::new(&mut out, 4096, 11, 22);
                let _ = w.write_all(b);
            }
        }
        out
    }
}

/// A body in `coding` when the request asked for it (and `coding` is not switched off), as is otherwise.
pub fn encoded(r: &Req, coding: Option<Coding>, status: u16, headers: &[(&str, &str)], body: Vec<u8>) -> Response<Body> {
    match coding.filter(|&c| r.accepts(c)) {
        Some(c) => respond(status, &[headers, &[("content-encoding", c.name()), ("vary", "Accept-Encoding")]].concat(), c.encode(&body)),
        None => respond(status, headers, body),
    }
}

// ---------------------------------------------------------------- clocks

pub const DAY_MS: i64 = 86_400_000;

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// A moment as ISO 8601 in UTC, to the millisecond: `2026-09-21T14:13:20.123Z`.
pub fn iso(ms: i64) -> String {
    let (day, rem) = (ms.div_euclid(DAY_MS), ms.rem_euclid(DAY_MS));
    let (y, m, d) = civil(day);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000)
}

/// Midnight UTC of the day `ms` falls on.
pub fn day_start(ms: i64) -> i64 {
    ms.div_euclid(DAY_MS) * DAY_MS
}

/// Days since 1970-01-01 → (year, month, day), proleptic Gregorian (H. Hinnant's algorithm).
fn civil(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

// ---------------------------------------------------------------- hashes and chance

pub fn md5_hex(s: &str) -> String {
    use md5::{Digest, Md5};
    hex(&Md5::digest(s.as_bytes()))
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// `n` random bytes as lower-case hex.
pub fn random_hex(n: usize) -> String {
    let mut b = vec![0u8; n];
    let _ = getrandom::fill(&mut b);
    hex(&b)
}

/// A version 4 UUID, lower case.
pub fn random_uuid() -> String {
    let mut b = [0u8; 16];
    let _ = getrandom::fill(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h = hex(&b);
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

// ---------------------------------------------------------------- the environment

/// A switch: on when set to anything but nothing or `0`.
pub fn switch(name: &str) -> bool {
    std::env::var(name).is_ok_and(|v| !v.is_empty() && v != "0")
}

/// A number from the environment: `None` when it is unset or is not one of that type.
pub fn env_number<T: FromStr>(name: &str) -> Option<T> {
    std::env::var(name).ok()?.trim().parse().ok()
}

/// PORT, or the mock's own default.
pub fn port(fallback: u16) -> u16 {
    env_number("PORT").unwrap_or(fallback)
}

/// Keeps a log from growing without end: past `2 * half` entries, the older half goes.
pub fn push_capped<T>(log: &mut Vec<T>, x: T, half: usize) {
    log.push(x);
    if log.len() > 2 * half {
        log.drain(..half);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_is_utc_to_the_millisecond() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_790_000_000_123), "2026-09-21T14:13:20.123Z");
        assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00.000Z");
        assert_eq!(iso(-1), "1969-12-31T23:59:59.999Z");
    }

    #[test]
    fn a_path_has_its_dot_segments_resolved() {
        let req = Request::get("/a/../Items?x=1&x=2&y=%20z").body(()).unwrap();
        let u = url_of(&req);
        assert_eq!(u.path(), "/Items");
        assert_eq!(u.query_pairs().find(|(k, _)| k == "x").unwrap().1, "1");
    }

    #[test]
    fn a_capped_log_drops_its_older_half() {
        let mut log = Vec::new();
        for i in 0..5 {
            push_capped(&mut log, i, 2);
        }
        assert_eq!(log, [2, 3, 4]);
    }
}
