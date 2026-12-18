//! `qa-mock arr`: pretend Sonarr, Radarr and Seerr, all invented, on one port under base paths (which
//! also proves that finstats keeps a base path). Local QA only; never part of the repository.
//!   /sonarr /radarr /radarr4k /seerr      plus /moved (a redirect)
//!   /__seen                               every request so far
//!   /__arrive?id=n  /__delete?id=n        a Seerr request's media arrives, or the request is purged
//!   /__down?on=1                          every service answers 503 until /__down?on=0: a server that stopped answering
//! Environment: PORT (8193), NO_COMPRESS.
use crate::http::{self, Body, Coding, DAY_MS, JSON, Req, iso, md5_hex, now_ms, switch};
use base64::Engine as _;
use hyper::body::Incoming;
use hyper::{Method, Request, Response};
use regex::Regex;
use serde_json::{Value, json};
use std::cmp::Reverse;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};

// Credentials that are not finstats' own but ride in what these services answer, exactly where the real ones put
// them: an indexer's API key in a grab's download URL, a download client's password in a queue error, a Seerr user's
// e-mail and tokens. finstats must never hand any of them to anybody (checks/escalation.mjs).
const PROBE_INDEXER: &str = "qa-indexer-apikey-probe";
const PROBE_CLIENT: &str = "qa-client-password-probe";
const PROBE_EMAIL: &str = "qa-probe-email@example.invalid";
const PROBE_PLEX: &str = "qa-plex-token-probe";
const PROBE_SEERR_JF: &str = "qa-seerr-jellyfin-token-probe";
const PROBE_TORRENT: &str = "qa-passkey-probe";

const SEERR_KEY: &str = "qa-seerr-key";
const HOUR_MS: i64 = 3_600_000;

// A 1×1 PNG: enough to be an image.
pub const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

static COVER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/api/v3/mediacover/[0-9]+/poster-(250|500)\.jpg$").expect("a valid pattern"));
static ONE_REQUEST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/api/v1/request/([0-9]+)$").expect("a valid pattern"));
static TITLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/api/v1/(movie|tv)/([0-9]+)$").expect("a valid pattern"));

#[derive(Clone, Copy, PartialEq)]
enum App {
    Sonarr,
    Radarr,
}

/// One Sonarr or Radarr, under its base path.
struct Instance {
    base: &'static str,
    app: App,
    /// The 4K Radarr: it follows one of the same films, and has nothing downloading.
    uhd: bool,
    key: &'static str,
    version: &'static str,
}

const INSTANCES: [Instance; 3] = [
    Instance { base: "sonarr", app: App::Sonarr, uhd: false, key: "qa-sonarr-key", version: "4.0.9.2244" },
    Instance { base: "radarr", app: App::Radarr, uhd: false, key: "qa-radarr-key", version: "5.11.0.9244" },
    Instance { base: "radarr4k", app: App::Radarr, uhd: true, key: "qa-radarr4k-key", version: "5.11.0.9244" },
];

impl App {
    fn name(self) -> &'static str {
        match self {
            App::Sonarr => "Sonarr",
            App::Radarr => "Radarr",
        }
    }
}

struct Data {
    series: Vec<Value>,
    episodes: Vec<Value>,
    movies: Vec<Value>,
    queue_sonarr: Vec<Value>,
    queue_radarr: Vec<Value>,
    /// Newest first; each entry knows whether it is Sonarr's (`"tv": true`) or Radarr's.
    history: Vec<Value>,
}

/// A Seerr request as it stands, and whether it has been purged.
struct Wish {
    json: Value,
    deleted: bool,
}

impl Wish {
    /// What Seerr's `filter=` calls it.
    fn state(&self) -> &'static str {
        match (self.json["status"].as_i64(), self.json["media"]["status"].as_i64()) {
            (Some(1), _) => "pending",
            (Some(3), _) => "declined",
            (_, Some(5)) => "available",
            _ => "processing",
        }
    }
}

struct Live {
    seen: Vec<Value>, // every request, so a check can prove what was (not) asked
    wishes: Vec<Wish>,
    down: bool,
}

struct Mock {
    port: u16,
    coding: Option<Coding>,
    data: Data,
    live: Mutex<Live>,
}

/// `{...a, ...b}`: b's keys set on a, a key a already has keeping its place.
fn merged(mut a: Value, b: Value) -> Value {
    if let (Some(a), Value::Object(b)) = (a.as_object_mut(), b) {
        a.extend(b);
    }
    a
}

// ---- invented calendars. Titles match the demo library where a show already exists (so they link), and some do not.
fn calendars(now: i64) -> (Vec<Value>, Vec<Value>, Vec<Value>) {
    // An episode airs at 19:00 UTC; a film's release is a day.
    let airs = |days: i64| (iso(http::day_start(now + days * DAY_MS) + 19 * HOUR_MS)).replace(".000Z", "Z");
    let day = |days: i64| format!("{}T00:00:00Z", &iso(now + days * DAY_MS)[..10]);
    let series = vec![
        json!({"id": 11, "title": "Harbour Street", "year": 2018, "tvdbId": 371001, "imdbId": "tt9911001"}),
        json!({"id": 12, "title": "Low Orbit", "year": 2021, "tvdbId": 371002, "imdbId": "tt9911002"}),
        json!({"id": 13, "title": "Tiny Giants", "year": 2023, "tvdbId": 371003, "imdbId": "tt9911003"}),
        json!({"id": 14, "title": "The Rookery", "year": 2015, "tvdbId": 371004, "imdbId": "tt9911004"}),
        json!({"id": 15, "title": "Paper Lanterns", "year": 2026, "tvdbId": 371005, "imdbId": "tt9911005"}), // new: not in the library yet
    ];
    let episode = |id: i64, s: &Value, season: i64, number: i64, title: &str, days: i64, extra: Value| {
        let aired = airs(days);
        let series = merged(s.clone(), json!({"tmdbId": 0, "status": "continuing", "images": []}));
        merged(json!({"id": id, "seriesId": s["id"], "tvdbId": 9000 + id, "seasonNumber": season, "episodeNumber": number, "title": title,
            "airDate": &aired[..10], "airDateUtc": aired, "hasFile": false, "monitored": true, "runtime": 45, "series": series}), extra)
    };
    let s = &series;
    let episodes = vec![
        episode(501, &s[1], 3, 9, "The Long Way Down", 0, json!({"hasFile": true})), episode(502, &s[0], 5, 1, "Low Tide", 1, json!({})),
        episode(503, &s[4], 1, 1, "Pilot", 2, json!({})), episode(504, &s[2], 3, 1, "Small Beginnings", 3, json!({})),
        episode(505, &s[1], 3, 10, "Re-entry", 7, json!({"finaleType": "season"})), episode(506, &s[0], 5, 2, "Salt", 8, json!({})),
        episode(507, &s[3], 7, 1, "A Parliament of Rooks", 10, json!({})), episode(508, &s[4], 1, 2, "Ink", 9, json!({})),
        episode(509, &s[0], 5, 3, "Undertow", 15, json!({})), episode(510, &s[2], 3, 2, "Growing Pains", 24, json!({})),
        episode(511, &s[1], 3, 8, "Apogee", -3, json!({"hasFile": true})),
    ];
    let movies = vec![
        json!({"id": 21, "title": "Northern Static", "year": 2026, "tmdbId": 981001, "imdbId": "tt9921001", "hasFile": false, "monitored": true,
            "inCinemas": day(-60), "digitalRelease": day(4), "physicalRelease": day(35)}),
        json!({"id": 22, "title": "The Cartographer", "year": 2026, "tmdbId": 981002, "imdbId": "tt9921002", "hasFile": false, "monitored": true, "inCinemas": day(6)}),
        json!({"id": 23, "title": "Open Water Club", "year": 2024, "tmdbId": 981003, "imdbId": "tt9921003", "hasFile": true, "monitored": true, "physicalRelease": day(12)}),
    ];
    (series, episodes, movies)
}

// ---- invented requests. Seerr users carry the Jellyfin id of the demo users (md5 of "u" + name), except one who signed up locally.
struct Asked {
    who: &'static str,
    kind: &'static str,
    /// The ids Seerr knows the title by.
    media: Value,
    status: i64,
    media_status: i64,
    days_ago: i64,
    /// How many hours after the request the title arrived, if it did.
    arrived_h: Option<i64>,
    seasons: &'static [i64],
    uhd: bool,
}

fn wishes(now: i64) -> Vec<Value> {
    let seerr_user = |id: i64, name: &str, linked: bool| {
        json!({"id": id, "displayName": if name == "leo" { "Leo the Lion" } else { name }, "username": name,
            "jellyfinUsername": linked.then_some(name), "jellyfinUserId": linked.then(|| md5_hex(&format!("u{name}"))), "avatar": "",
            "email": format!("{name}@example.invalid")})
    };
    let person = |who: &str| match who {
        "alex" => seerr_user(1, "alex", true),
        "maria" => seerr_user(2, "maria", true),
        "jonas" => seerr_user(3, "jonas", true),
        "leo" => seerr_user(4, "leo", true),
        _ => seerr_user(5, "guest", false),
    };
    let asked = |who, kind, media, status, media_status, days_ago, arrived_h, seasons| Asked { who, kind, media, status, media_status, days_ago, arrived_h, seasons, uhd: false };
    let all = [
        asked("jonas", "tv", json!({"tmdbId": 871002, "tvdbId": 371002}), 2, 5, 200, Some(5), &[1, 2, 3]), // Low Orbit: in the library, and he watches it
        asked("maria", "tv", json!({"tmdbId": 871003, "tvdbId": 371003}), 2, 5, 150, Some(30), &[1, 2]), // Tiny Giants
        asked("alex", "movie", json!({"tmdbId": 981003, "imdbId": "tt9921003"}), 2, 5, 90, Some(2), &[]), // Open Water Club: arrived in two hours
        Asked { uhd: true, ..asked("alex", "movie", json!({"tmdbId": 981003, "imdbId": "tt9921003"}), 2, 5, 89, Some(1), &[]) }, // ...and again in 4K: one wish
        asked("leo", "tv", json!({"tmdbId": 871004, "tvdbId": 371004}), 2, 5, 60, Some(50), &[7]), // The Rookery, a season nobody has played
        asked("maria", "movie", json!({"tmdbId": 981001}), 2, 3, 3, None, &[]), // Northern Static: approved, on its way
        asked("jonas", "tv", json!({"tmdbId": 871005, "tvdbId": 371005}), 2, 3, 2, None, &[1]), // Paper Lanterns: new to the library
        asked("leo", "movie", json!({"tmdbId": 981002}), 1, 2, 1, None, &[]), // The Cartographer: waiting for approval
        asked("guest", "movie", json!({"tmdbId": 981009}), 3, 1, 20, None, &[]), // declined, by someone Seerr cannot place
        asked("alex", "movie", json!({"tmdbId": 981010}), 2, 3, 45, None, &[]), // never in Sonarr/Radarr: Seerr names it
    ];
    all.into_iter().zip(1..).map(|(a, id)| {
        let created = now - a.days_ago * DAY_MS;
        let by = merged(person(a.who), json!({"email": PROBE_EMAIL, "plexToken": PROBE_PLEX, "jellyfinAuthToken": PROBE_SEERR_JF, "jellyfinDeviceId": "qa-device"}));
        let media = merged(json!({"mediaType": a.kind, "status": a.media_status, "status4k": if a.uhd { 5 } else { 1 },
            "mediaAddedAt": a.arrived_h.map(|h| iso(created + h * HOUR_MS)), "jellyfinMediaId": null}), a.media);
        let seasons: Vec<Value> = a.seasons.iter().map(|&n| json!({"id": n, "seasonNumber": n, "status": a.status})).collect();
        json!({"id": id, "status": a.status, "type": a.kind, "is4k": a.uhd, "createdAt": iso(created),
            "updatedAt": iso(created + a.arrived_h.unwrap_or(1) * HOUR_MS), "seasons": seasons, "requestedBy": by, "media": media})
    }).collect()
}

// ---- what is downloading. One season pack (three episodes, one hash), one single episode, one usenet film with a
// stuck import, one film whose torrent is stalled, and one old film nobody asked for.
fn queues() -> (Vec<Value>, Vec<Value>) {
    let pack = "aa11bb22cc33dd44ee55ff6677889900";
    let single = "1111222233334444555566667777888";
    let film = "cafe0babe0dead0beef0feed0face000";
    let mut sonarr: Vec<Value> = (1..=3).map(|n: i64| {
        json!({"id": 100 + n, "seriesId": 12, "seasonNumber": 3, "episodeId": 500 + n, "episode": {"seasonNumber": 3, "episodeNumber": n, "title": format!("Episode {n}")},
            "series": {"id": 12, "title": "Low Orbit", "tvdbId": 371002, "tmdbId": 0}, "title": "Low.Orbit.S03.1080p.WEB-DL", "size": 9_000_000_000i64, "sizeleft": 3_000_000_000i64,
            "timeleft": "00:21:40", "status": "downloading", "trackedDownloadState": "downloading", "trackedDownloadStatus": "ok", "protocol": "torrent",
            "downloadClient": "qBittorrent", "downloadId": pack.to_uppercase()})
    }).collect();
    sonarr.push(json!({"id": 110, "seriesId": 11, "seasonNumber": 5, "episodeId": 502, "episode": {"seasonNumber": 5, "episodeNumber": 1, "title": "Low Tide"},
        "series": {"id": 11, "title": "Harbour Street", "tvdbId": 371001}, "title": "Harbour.Street.S05E01.1080p", "size": 2_000_000_000i64, "sizeleft": 2_000_000_000i64,
        "timeleft": null, "status": "queued", "trackedDownloadState": "downloading", "trackedDownloadStatus": "ok", "protocol": "torrent", "downloadClient": "Transmission",
        "downloadId": single}));
    let radarr = vec![
        json!({"id": 120, "movieId": 21, "movie": {"id": 21, "title": "Northern Static", "year": 2026, "tmdbId": 981001}, "title": "Northern.Static.2026.2160p",
            "size": 40_000_000_000i64, "sizeleft": 0, "status": "completed", "trackedDownloadState": "importPending", "trackedDownloadStatus": "warning",
            "statusMessages": [{"title": "One file was not imported", "messages": ["Not a preferred word upgrade"]}],
            "protocol": "usenet", "downloadClient": "SABnzbd", "downloadId": "SABnzbd_nzo_abc123"}),
        json!({"id": 121, "movieId": 22, "movie": {"id": 22, "title": "The Cartographer", "year": 2026, "tmdbId": 981002}, "title": "The.Cartographer.2026.1080p",
            "size": 8_000_000_000i64, "sizeleft": 6_000_000_000i64, "timeleft": "02:00:00", "status": "warning", "trackedDownloadState": "downloading", "trackedDownloadStatus": "warning",
            "errorMessage": format!("The download is stalled with no connections (qBittorrent at http://admin:{PROBE_CLIENT}@10.0.0.5:8080/api/v2?apikey={PROBE_INDEXER})"),
            "protocol": "torrent", "downloadClient": "Deluge", "downloadId": film}),
        // An old film somebody added straight in Radarr: on no calendar and in no request, but Radarr still has its artwork.
        json!({"id": 122, "movieId": 24, "movie": {"id": 24, "title": "The Long Rain", "year": 1992, "tmdbId": 981004}, "title": "The.Long.Rain.1992.1080p.BluRay",
            "size": 6_000_000_000i64, "sizeleft": 4_000_000_000i64, "timeleft": "03:30:00", "status": "downloading", "trackedDownloadState": "downloading",
            "trackedDownloadStatus": "ok", "protocol": "torrent", "downloadClient": "qBittorrent", "downloadId": "longrain00000000000000000000000"}),
    ];
    (sonarr, radarr)
}

// ---- an invented history: three hundred days of imports, a few failures, three indexers.
fn history(now: i64, series: &[Value], movies: &[Value]) -> Vec<Value> {
    const INDEXERS: [&str; 3] = ["Northern Tracker", "The Usenet Barn", "Open Index"];
    const QUALITIES: [&str; 4] = ["WEBDL-1080p", "Bluray-1080p", "WEBDL-2160p", "HDTV-720p"];
    let mut history = Vec::new();
    // An entry is what happened and to what; `data` is the grab's unless the event has its own.
    let mut entry = |event: &str, what: &Value, data: Option<Value>| {
        let mut e = merged(json!({"id": history.len() + 1, "eventType": event}), what.clone());
        if let Some(data) = data {
            e["data"] = data;
        }
        history.push(e);
    };
    for d in 0..300usize {
        let per_day = if d % 7 == 0 { 4 } else if d % 3 == 0 { 2 } else { 1 };
        for n in 0..per_day {
            let k = d + n;
            let tv = k % 3 != 0;
            let client = if k % 4 == 0 { "SABnzbd" } else { "qBittorrent" };
            let size = (1_000_000_000 + ((d * 7 + n) % 40) as u64 * 1_000_000_000).to_string(); // Sonarr and Radarr write it as text
            let title = |x: &Value| x["title"].as_str().unwrap_or_default().to_string();
            let about = if tv {
                let (sr, season, number) = (&series[k % series.len()], 1 + n % 3, 1 + d % 10);
                json!({"series": {"title": title(sr), "tvdbId": sr["tvdbId"]}, "episode": {"seasonNumber": season, "episodeNumber": number},
                    "sourceTitle": format!("{}.S0{season}E0{number}.1080p", title(sr).replace(' ', "."))})
            } else {
                let mv = &movies[k % movies.len()];
                json!({"movie": {"title": title(mv), "tmdbId": mv["tmdbId"]}, "sourceTitle": format!("{}.2026.1080p", title(mv).replace(' ', "."))})
            };
            let grab = json!({"size": size, "indexer": INDEXERS[k % INDEXERS.len()], "protocol": if k % 4 == 0 { "1" } else { "2" }, "downloadClient": client,
                "downloadUrl": format!("https://indexer.example.invalid/api?t=get&id={d}{n}&apikey={PROBE_INDEXER}"),
                "nzbInfoUrl": format!("https://indexer.example.invalid/details/{d}{n}?apikey={PROBE_INDEXER}"),
                "guid": format!("https://tracker.example.invalid/download.php?id={d}{n}&passkey={PROBE_TORRENT}"), "torrentInfoHash": "ABCDEF0123456789ABCDEF0123456789ABCDEF01"});
            let what = merged(json!({"date": iso(now - d as i64 * DAY_MS + n as i64 * 37 * 60_000), "quality": {"quality": {"name": QUALITIES[k % QUALITIES.len()]}},
                "downloadId": format!("hist{d}{n}"), "data": grab}), merged(about, json!({"tv": tv})));
            entry("grabbed", &what, None);
            if k % 17 == 0 {
                entry("downloadFailed", &what, None);
            } else {
                // As Sonarr's and Radarr's HistoryService write it: an import names no indexer and no protocol (those are
                // the grab's), only the size, the client and where the file went. A mock that copied the grab's data
                // here hid an Indexers and Protocols breakdown that was always empty on a real install.
                entry(if tv { "downloadFolderImported" } else { "movieFolderImported" }, &what,
                    Some(json!({"size": size, "downloadClient": client, "downloadClientName": client, "droppedPath": "/downloads/complete/x", "importedPath": "/media/x"})));
            }
        }
    }
    history.push(json!({"id": history.len() + 1, "eventType": "episodeFileRenamed", "date": iso(now), "sourceTitle": "a rename", "series": {"title": "Low Orbit"}, "data": {}, "tv": true}));
    history.sort_by_cached_key(|h| Reverse(h["date"].as_str().unwrap_or_default().to_string())); // newest first; a stable sort keeps a day's order
    history
}

impl Mock {
    fn live(&self) -> MutexGuard<'_, Live> {
        self.live.lock().unwrap_or_else(|e| e.into_inner())
    }

    // A reply is compressed when the caller asked for it, which Sonarr, Radarr and Seerr all do and finstats has
    // asked for since 1.4.2. Brotli here, gzip in the Jellyfin mock, so both paths are exercised. Posters are
    // left as they are.
    fn send(&self, r: &Req, status: u16, body: &Value) -> Response<Body> {
        http::encoded(r, self.coding, status, &[JSON], body.to_string().into_bytes())
    }

    fn send_text(&self, r: &Req, status: u16, text: &str, extra: &[(&str, &str)]) -> Response<Body> {
        http::encoded(r, self.coding, status, &[&[("content-type", "text/plain")], extra].concat(), text.as_bytes().to_vec())
    }

    fn ok(&self, r: &Req, body: &Value) -> Response<Body> {
        self.send(r, 200, body)
    }

    fn history_of(&self, app: App) -> impl Iterator<Item = &Value> {
        self.data.history.iter().filter(move |h| h["tv"] == (app == App::Sonarr))
    }

    fn arr(&self, r: &Req, arr: &Instance, path: &str) -> Response<Body> {
        let app = arr.app.name();
        if r.header("x-api-key") != Some(arr.key) {
            return self.send(r, 401, &json!({"error": "Unauthorized"}));
        }
        if r.method != Method::GET {
            return self.send(r, 405, &json!({"error": format!("finstats sent {} to {app}", r.method)}));
        }
        let d = &self.data;
        match path {
            "/api/v3/system/status" => self.ok(r, &json!({"appName": app, "instanceName": app, "version": arr.version, "startupPath": "/app", "urlBase": format!("/{}", arr.base)})),
            "/api/v3/calendar" => match arr.app {
                App::Sonarr if r.param("includeSeries").as_deref() == Some("true") => self.ok(r, &json!(d.episodes)),
                App::Sonarr => self.ok(r, &Value::Array(d.episodes.iter().cloned().map(|mut e| {
                    if let Some(o) = e.as_object_mut() {
                        o.shift_remove("series");
                    }
                    e
                }).collect())),
                // The 4K Radarr follows one of the same films: finstats must show it once.
                App::Radarr => self.ok(r, &json!(if arr.uhd { &d.movies[..1] } else { &d.movies[..] })),
            },
            "/api/v3/movie" => self.ok(r, &json!(matching(&d.movies, "tmdbId", r.number("tmdbId")))),
            "/api/v3/series" => self.ok(r, &json!(matching(&d.series, "tvdbId", r.number("tvdbId")))),
            "/api/v3/history" => {
                // Pages are counted from 1; a page or a size that is not a positive whole number is the default one.
                let page = r.number("page").filter(|&p: &usize| p > 0).unwrap_or(1);
                let size = r.number("pageSize").filter(|&s: &usize| s > 0).unwrap_or(20);
                let records: Vec<&Value> = self.history_of(arr.app).skip((page - 1) * size).take(size).collect();
                self.ok(r, &json!({"page": page, "pageSize": size, "totalRecords": self.history_of(arr.app).count(), "records": records}))
            }
            "/api/v3/history/since" => {
                let since = r.param("date").unwrap_or_default();
                self.ok(r, &json!(self.history_of(arr.app).filter(|h| h["date"].as_str().unwrap_or_default() >= since.as_str()).collect::<Vec<_>>()))
            }
            "/api/v3/queue" => {
                let records: &[Value] = match (arr.app, arr.uhd) {
                    (App::Sonarr, _) => &d.queue_sonarr,
                    (App::Radarr, false) => &d.queue_radarr,
                    (App::Radarr, true) => &[],
                };
                self.ok(r, &json!({"page": 1, "pageSize": r.number::<usize>("pageSize").unwrap_or(10), "totalRecords": records.len(), "records": records}))
            }
            p if COVER.is_match(p) => {
                if http::switch("NO_FACES") {
                    return http::empty(404); // the documentation's screenshots: initials say more than a blue square
                }
                let png = base64::engine::general_purpose::STANDARD.decode(PNG).expect("a valid image");
                http::respond(200, &[("content-type", "image/png")], png)
            }
            p => self.send(r, 404, &json!({"error": format!("not mocked: {p}")})),
        }
    }

    fn seerr(&self, r: &Req, path: &str) -> Response<Body> {
        if r.method != Method::GET {
            return self.send(r, 405, &json!({"error": format!("finstats sent {} to Seerr", r.method)}));
        }
        if path == "/api/v1/status" {
            return self.ok(r, &json!({"version": "2.3.0", "commitTag": "qa", "updateAvailable": false}));
        }
        if r.header("x-api-key") != Some(SEERR_KEY) {
            return self.send(r, 403, &json!({"message": "You do not have permission to access this endpoint"}));
        }
        if path == "/api/v1/auth/me" {
            return self.ok(r, &json!({"id": 1, "displayName": "alex", "email": "alex@example.invalid", "permissions": 2}));
        }
        if path == "/api/v1/request" {
            return self.ok(r, &self.requests(r));
        }
        if let Some(c) = ONE_REQUEST.captures(path) {
            let id: Option<i64> = c[1].parse().ok();
            return match self.live().wishes.iter().find(|w| !w.deleted && w.json["id"].as_i64() == id) {
                Some(w) => self.ok(r, &w.json),
                None => self.send(r, 404, &json!({"message": "Request not found."})),
            };
        }
        if let Some(c) = TITLE.captures(path) {
            return match (&c[1], &c[2]) {
                ("movie", "981009") => self.ok(r, &json!({"id": 981009, "title": "Salt and Iron", "releaseDate": "2025-03-14"})),
                ("movie", "981010") => self.ok(r, &json!({"id": 981010, "title": "The Quiet Division", "releaseDate": "2026-01-09"})),
                _ => self.send(r, 404, &json!({"message": "not found"})),
            };
        }
        self.send(r, 404, &json!({"message": format!("not mocked: {path}")}))
    }

    /// One page of requests, most recently changed first. `take` that is not a positive whole number is 20.
    fn requests(&self, r: &Req) -> Value {
        let take = r.number("take").filter(|&t: &usize| t > 0).unwrap_or(20);
        let skip: usize = r.number("skip").unwrap_or(0);
        let filter = r.given("filter").unwrap_or_else(|| "all".into());
        let live = self.live();
        let mut list: Vec<&Value> = live.wishes.iter().filter(|w| !w.deleted && (filter == "all" || w.state() == filter)).map(|w| &w.json).collect();
        list.sort_by_key(|x| Reverse(x["updatedAt"].as_str().unwrap_or_default()));
        let results: Vec<&Value> = list.iter().skip(skip).take(take).copied().collect();
        json!({"pageInfo": {"pages": list.len().div_ceil(take), "pageSize": take, "results": list.len(), "page": skip / take + 1}, "results": results})
    }

    /// `/__arrive?id=n` and `/__delete?id=n`. The media changes, the request does not.
    fn change(&self, r: &Req, arrive: bool) -> Response<Body> {
        let id: Option<i64> = r.number("id");
        let mut live = self.live();
        let Some(wish) = live.wishes.iter_mut().find(|w| id.is_some() && w.json["id"].as_i64() == id) else {
            return self.send_text(r, 500, "no such request", &[]);
        };
        if arrive {
            wish.json["media"]["status"] = json!(5);
            wish.json["media"]["mediaAddedAt"] = json!(iso(now_ms()));
        } else {
            wish.deleted = true;
        }
        self.send_text(r, 200, "ok", &[])
    }

    async fn handle(self: Arc<Self>, req: Request<Incoming>) -> Response<Body> {
        let r = Req::read(req).await;
        let path = r.path();
        let query = if r.query().is_empty() { String::new() } else { format!("?{}", r.query()) };
        self.live().seen.push(json!({"method": r.method.as_str(), "path": path, "query": query,
            "hasKey": r.header("x-api-key").is_some_and(|k| !k.is_empty()), "enc": r.header("accept-encoding").unwrap_or_default()}));
        match path {
            "/__seen" => return self.ok(&r, &json!(self.live().seen)),
            "/__arrive" => return self.change(&r, true),
            "/__delete" => return self.change(&r, false),
            "/__down" => {
                self.live().down = r.flag("on");
                return self.send_text(&r, 200, "ok", &[]);
            }
            _ => {}
        }
        if self.live().down {
            return self.send_text(&r, 503, "Service Unavailable", &[]);
        }
        if let Some(rest) = path.strip_prefix("/moved") {
            return self.send_text(&r, 307, "", &[("location", &format!("http://127.0.0.1:{}/sonarr{rest}", self.port))]);
        }
        let (base, sub) = path[1..].split_once('/').map_or((&path[1..], String::from("/")), |(b, s)| (b, format!("/{s}")));
        match base {
            "seerr" => self.seerr(&r, &sub),
            _ => match INSTANCES.iter().find(|i| i.base == base) {
                Some(arr) => self.arr(&r, arr, &sub),
                None => self.send_text(&r, 404, "nothing here", &[]),
            },
        }
    }
}

/// The records whose `key` is `id`; none when there is no id to match.
fn matching<'a>(records: &'a [Value], key: &str, id: Option<i64>) -> Vec<&'a Value> {
    records.iter().filter(|m| id.is_some() && m[key].as_i64() == id).collect()
}

pub async fn run() {
    let port = http::port(8193);
    let now = now_ms();
    let (series, episodes, movies) = calendars(now);
    let (queue_sonarr, queue_radarr) = queues();
    let history = history(now, &series, &movies);
    let wishes = wishes(now).into_iter().map(|json| Wish { json, deleted: false }).collect();
    let mock = Arc::new(Mock {
        port,
        coding: (!switch("NO_COMPRESS")).then_some(Coding::Brotli),
        data: Data { series, episodes, movies, queue_sonarr, queue_radarr, history },
        live: Mutex::new(Live { seen: Vec::new(), wishes, down: false }),
    });
    let listener = http::bind(port).await;
    println!("mock arr services on :{port}");
    http::serve(listener, move |req| mock.clone().handle(req)).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_import_names_no_indexer() {
        let (series, _, movies) = calendars(0);
        let h = history(0, &series, &movies);
        let import = h.iter().find(|e| e["eventType"] == "downloadFolderImported").unwrap();
        assert!(import["data"].get("indexer").is_none());
        let grab = h.iter().find(|e| e["eventType"] == "grabbed").unwrap();
        assert!(grab["data"]["downloadUrl"].as_str().unwrap().contains(PROBE_INDEXER));
    }

    #[test]
    fn a_request_is_in_the_state_seerr_filters_it_by() {
        let states: Vec<&str> = wishes(0).into_iter().map(|json| Wish { json, deleted: false }.state()).collect();
        assert_eq!(states, ["available", "available", "available", "available", "available", "processing", "processing", "pending", "declined", "processing"]);
    }
}
