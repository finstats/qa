//! `qa-mock jellyfin`: a pretend Jellyfin that answers just enough for finstats to look alive in
//! screenshots, and misbehaves on purpose where a stage asks it to.
//!
//! Environment: PORT (8197), IDLE, NO_COMPRESS, SESSIONS_END_MS, PAUSED_CHATTY, TRANSCODE_SETTLES,
//! TASKS_STUCK, TASKS_QUIET, and for the socket SOCKET_OFF, SOCKET_SILENT, SOCKET_CAMEL, SOCKET_DIE_MS,
//! SUBSCRIBE_MUTE (each described where it acts).
use crate::http::{self, Body, Coding, JSON, Req, env_number, iso, md5_hex as hid, now_ms, push_capped, switch};
use base64::Engine as _;
use bytes::Bytes;
use hyper::body::Incoming;
use hyper::{Method, Request, Response};
use hyper_util::rt::TokioIo;
use regex::Regex;
use serde_json::{Map, Value, json};
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::pin::Pin;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::time::{Instant, Interval, MissedTickBehavior, Sleep};

// Jellyfin's /socket, by hand: enough of RFC 6455 to push session lists at finstats and to misbehave
// on purpose (refusing the upgrade outright, cutting connections, staying silent), which a websocket
// library would not let a server do.
//   SOCKET_OFF=1     refuse the upgrade, like a server that predates it or a proxy that eats it
//   SOCKET_SILENT=1  accept, then never answer SessionsStart (the "does not speak this" case)
//   SOCKET_CAMEL=1   push camelCase keys, as a server that was never asked for PascalCase would
//   SOCKET_DIE_MS=n  cut every connection after n ms, to watch finstats fall back to polling
//   SOCKET_CLOSE_MS=n  close every connection politely after n ms: a Close frame, as a Jellyfin that restarts sends
//   SOCKET_LIE=1     push lists in which every playing session lacks the MediaStreams /Sessions gives it: another shape
//   SOCKET_LEFTOVER=n  n subscriptions nobody ended stay on every connection, so a stop does not silence it
//   SOCKET_GARBLE=1  answer SessionsStart with a "Sessions" message whose Data is not a list
const GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

// Sign-in, so the whole of auth.rs can be exercised from outside: finstats forwards the credentials
// here, mints its own token and immediately ends the Jellyfin session it just created. `logged_out`
// records that last step, because "finstats leaves no Jellyfin session behind" is a promise in the README.
const PASSWORD: &str = "qa-correct-horse";

/// .NET's ticks: 10 million to the second.
const TICKS_PER_S: i64 = 10_000_000;
const TICKS_PER_MS: i64 = TICKS_PER_S / 1000;

// Quick Connect, as Jellyfin 10.10 to 12 does it (QuickConnectManager): a code is asked for by a client that says which
// device it is, somebody signed in approves it, and its secret is then traded for the sign-in, as often as it is asked
// within ten minutes of the approval. The session is made at the *approval*, and whoever approved is remembered as they
// were then. Approving signs the same person out of that device first, so a token handed out before for it is dead.
//   /qa/quick?on=0|1                    the switch in Jellyfin's settings (on by default, as there); answers the codes too
//   /qa/quick/approve?code=…&name=sam   what that person typing the code into Jellyfin does
//   /qa/quick/age?ms=n                  that long passes for every code
const QUICK_MS: i64 = 10 * 60_000;

/// One code, and whom it signs in once approved.
struct Quick {
    secret: String,
    code: String,
    added: i64,
    device: String,
    client: Value,
    approved: Option<(i64, &'static str, Value)>,
}

impl Quick {
    fn json(&self) -> Value {
        let mut v = json!({"Authenticated": self.approved.is_some(), "Secret": self.secret, "Code": self.code, "DateAdded": iso(self.added)});
        if let (Some(v), Some(client)) = (v.as_object_mut(), self.client.as_object()) {
            v.extend(client.clone());
        }
        v
    }
}

static TOKEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"Token="?([0-9a-f]+)"?"#).expect("a valid pattern"));
static DEVICE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"DeviceId="([^"]+)""#).expect("a valid pattern"));

struct Switches {
    socket_off: bool,
    socket_silent: bool,
    socket_leftover: usize,
    socket_camel: bool,
    socket_die: Option<Duration>,
    socket_close: Option<Duration>,
    socket_lie: bool,
    socket_garble: bool,
    subscribe_mute: bool,
    paused_chatty: bool,
    // TRANSCODE_SETTLES=ms: the shape a real Jellyfin reported (1.4.12). A play starts as a Transcode
    // with reasons, and after that long the client has settled back to direct play, while Jellyfin
    // keeps the TranscodingInfo, reasons and all, attached to the session. That pairing is what made
    // 1.4.11 write one `transcode` event per poll for the rest of the play.
    settles_after: Option<Duration>,
    tasks_stuck: bool,
    tasks_quiet: bool,
    coding: Option<Coding>,
}

impl Switches {
    fn from_env() -> Switches {
        let ms = |name| env_number::<u64>(name).filter(|&ms| ms > 0).map(Duration::from_millis);
        Switches {
            socket_off: switch("SOCKET_OFF"),
            socket_silent: switch("SOCKET_SILENT"),
            socket_leftover: std::env::var("SOCKET_LEFTOVER").ok().and_then(|n| n.parse().ok()).unwrap_or(0),
            socket_camel: switch("SOCKET_CAMEL"),
            socket_die: ms("SOCKET_DIE_MS"),
            socket_close: ms("SOCKET_CLOSE_MS"),
            socket_lie: switch("SOCKET_LIE"),
            socket_garble: switch("SOCKET_GARBLE"),
            subscribe_mute: switch("SUBSCRIBE_MUTE"),
            paused_chatty: switch("PAUSED_CHATTY"),
            settles_after: ms("TRANSCODE_SETTLES"),
            tasks_stuck: switch("TASKS_STUCK"),
            tasks_quiet: switch("TASKS_QUIET"),
            // Like a real Jellyfin: compress when asked. 1.4.2 made finstats ask, so every check in the suite
            // runs against a server that answers gzip; a client that cannot unpack it fails everywhere at once.
            coding: (!switch("NO_COMPRESS")).then_some(Coding::Gzip),
        }
    }
}

// What a Jellyfin administrator does to somebody, at runtime (/qa/policy?name=jonas&admin=1&disabled=0&gone=0):
// promote or demote them, disable them, delete them. A real Jellyfin refuses a disabled or deleted user
// at sign-in and leaves a deleted one out of /Users, and so does this one. Without a switch like this,
// "finstats follows the person as Jellyfin has them now" could only be tested by editing finstats'
// own database, which is the thing under test.
struct User {
    name: &'static str,
    admin: bool,
    disabled: bool,
    gone: bool,
    last_login: String,
    last_activity: String,
    /// The libraries Jellyfin opens to them by id, `None` for all of them (Jellyfin's default).
    folders: Option<Vec<String>>,
    /// Jellyfin's "allow remote connections", on by default.
    remote: bool,
}

impl User {
    /// A user as Jellyfin 10.10/10.11 writes one: the policy whole, as a real server always sends it, so that finstats reads
    /// the library access every Jellyfin gives and not a shape no server has.
    fn json(&self) -> Value {
        json!({"Id": hid(&format!("u{}", self.name)), "Name": self.name,
               "Policy": {"IsAdministrator": self.admin, "IsDisabled": self.disabled, "EnableRemoteAccess": self.remote,
                          "EnableAllFolders": self.folders.is_none(), "EnabledFolders": self.folders.clone().unwrap_or_default(),
                          "MaxParentalRating": null, "BlockedTags": [], "AllowedTags": [], "BlockUnratedItems": []},
               "LastLoginDate": self.last_login, "LastActivityDate": self.last_activity})
    }
}

/// A key finstats asked for in the wizard's last step.
struct ApiKey {
    app: String,
    token: String,
}

impl ApiKey {
    fn json(&self) -> Value {
        json!({"AppName": self.app, "AccessToken": self.token})
    }
}

// A crowd, for the capacity stage (checks/capacity.sh): POST /qa/crowd {"n": N, "items": [ids]} and /Sessions answers N
// more sessions, each a different person watching one of the items, positions moving with the clock. The answer is
// written out in chunks rather than built whole, so the mock is never the limit (a million sessions is ~600 MB of
// JSON). /qa/crowd-reads says when finstats asked for the sessions.
#[derive(Clone)]
struct Crowd {
    size: usize,
    /// Each item's id as a JSON string, ready to be written.
    items: Arc<[String]>,
    since: Instant,
}

struct State {
    users: Vec<User>,
    // How many times finstats has *asked* for the sessions. The whole point of the socket is that this
    // number stops climbing, so the socket check reads it rather than taking the feature's word for it.
    asked: u64,
    // …and how many session lists it has pushed, so a check can prove they stop while finstats is polling.
    pushed: u64,
    // Everything stops after SESSIONS_END_MS, so a check can watch finstats go back to listening.
    ended: bool,
    // Paused on demand (/qa/pause?on=1). A paused session is *frozen*: its position stops moving, so two
    // readings of it are identical, which is exactly why a real Jellyfin pushes nothing while paused.
    // `frozen` is where each session (by its Id, as JSON) stood at the last reading before the pause.
    paused: bool,
    frozen: HashMap<String, Value>,
    idle: bool, // IDLE at the start, flipped at runtime by /qa/idle?on=0
    // Sessions a check adds at runtime (POST /qa/extra with a JSON array; an empty array clears them): a client
    // that reports whatever it likes. DeviceName, Client, PlayState and the rest are the client's own word in a
    // real Jellyfin, so this is how "a user with a hostile app" is played without one. They are relayed as posted.
    extra: Vec<Value>,
    handed_out: Vec<String>,
    /// The device each token was handed to: signing one out ends every session of that device, as `SessionManager.Logout`
    /// does, a socket opened with another token or a key included.
    devices: HashMap<String, String>,
    keys: Vec<ApiKey>,
    logged_out: Vec<String>,
    /// Sign-ins asked about, whatever the answer was.
    asked_to_sign_in: u64,
    crowd: Crowd,
    crowd_reads: Vec<i64>,
    // Every request finstats sent, in order (/qa/requests?since=n). finstats reaches Jellyfin with an API key
    // that can do anything there, so what it asks for on somebody else's behalf (an image by id) is a
    // question worth being able to answer from the outside: nothing but the image, whatever the id said.
    requests: Vec<String>,
    // What Jellyfin "saved" since finstats last looked (POST /qa/artwork with a JSON array of items): the answer to
    // `/Items?MinDateLastSaved=`, and the only items whose pictures this mock serves: a replaced poster.
    artwork: Vec<Value>,
    // A server with something to say about itself (/qa/server?on=1&log=N): devices, plugins, its disks, and an activity
    // log of N entries, newest first, as Jellyfin pages and filters it. Off, it answers each with nothing, as before,
    // which is also what a server that never signed anybody in looks like, and what every other check was written against.
    server: bool,
    log: usize,
    log_newest: i64,
    // A library scan set to run every hour that took twenty minutes last time (/qa/scan-busy?on=1): a third of the time
    // scanning, which finstats' Capacity is there to notice.
    scan_busy: bool,
    // Titles with no theme song (/qa/themes?silent=id,id). Every other title has one, as a library with the theme
    // songs plugin does: GET /Items/{id}/ThemeSongs names it, and /Audio/{its id}/stream is a short, silent WAV.
    silent: Vec<String>,
    /// Every picture and every theme song answers 500 (/qa/broken?on=1): a server that is up and cannot give them.
    broken: bool,
    // People whose pictures the providers do not offer (/qa/portraits?none=id,id): GET /Items/{id}/RemoteImages lists
    // nothing for them, as on a server with the bug, though POST /Items/RemoteSearch/Person still finds them by name,
    // with their own TVDB id ("tv<id>", as GET /Items?Ids= says) and a picture, beside a namesake with another id. Those
    // also in `lost` (&lost=id,id) are found as the namesake only. Everybody else is offered one picture. POST
    // /Items/{id}/RemoteImages/Download saves it onto the person (it is then among what was saved since, as Jellyfin
    // re-saves a person it gave a portrait).
    faceless: Vec<String>,
    lost: Vec<String>,
    quick_off: bool,
    quick: Vec<Quick>,
}

pub struct Mock {
    started: Instant,
    info: Value,
    sw: Switches,
    signed_out: tokio::sync::broadcast::Sender<String>,
    state: Mutex<State>,
}

impl Mock {
    fn new() -> Mock {
        let now = now_ms();
        let users = ["alex", "maria", "jonas", "priya", "sam", "leo"].into_iter().zip(0..).map(|(name, i)| User {
            name, admin: i == 0, disabled: false, gone: false, folders: None, remote: true,
            last_login: iso(now - 3_600_000 * (i + 2)), last_activity: iso(now - 600_000 * (i + 1)),
        }).collect();
        Mock {
            started: Instant::now(),
            info: json!({"ServerName": "Home Cinema", "Version": "10.11.0", "Id": hid("server"), "OperatingSystemDisplayName": "Linux",
                         "SystemArchitecture": "X64", "HasUpdateAvailable": false, "HasPendingRestart": false}),
            sw: Switches::from_env(),
            signed_out: tokio::sync::broadcast::channel(16).0,
            state: Mutex::new(State {
                users, asked: 0, pushed: 0, ended: false, paused: false, frozen: HashMap::new(), idle: switch("IDLE"), extra: Vec::new(),
                handed_out: Vec::new(), devices: HashMap::new(), keys: Vec::new(), logged_out: Vec::new(), asked_to_sign_in: 0,
                crowd: Crowd { size: 0, items: Arc::from([]), since: Instant::now() }, crowd_reads: Vec::new(), requests: Vec::new(), artwork: Vec::new(),
                server: false, log: 0, log_newest: now, scan_busy: false, silent: Vec::new(), broken: false, faceless: Vec::new(), lost: Vec::new(),
                quick_off: false, quick: Vec::new(),
            }),
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    async fn handle(self: Arc<Self>, req: Request<Incoming>) -> Response<Body> {
        if http::is_upgrade(&req) {
            return self.upgrade(req);
        }
        let r = Req::read(req).await;
        let path = r.path();
        if !path.starts_with("/qa/") {
            push_capped(&mut self.lock().requests, format!("{} {}", r.method, r.target), 10_000);
        }
        match path {
            // What a stage throws and reads back. Answered plainly: this is the mock's own panel, not Jellyfin.
            "/qa/asked" => http::json(200, &json!({"asked": self.lock().asked})),
            "/qa/pushed" => http::json(200, &json!({"pushed": self.lock().pushed})),
            "/qa/pause" => http::json(200, &json!({"paused": self.set_switch(&r, |s| &mut s.paused)})),
            "/qa/idle" => http::json(200, &json!({"idle": self.set_switch(&r, |s| &mut s.idle)})),
            "/qa/policy" => self.policy(&r),
            "/qa/newcomer" => self.newcomer(&r),
            "/qa/extra" => self.set_extra(&r),
            "/qa/crowd" => self.set_crowd(&r),
            "/qa/crowd-reads" => self.crowd_reads(&r),
            "/qa/requests" => self.requests_since(&r),
            "/qa/logins" => self.logins(),
            "/qa/scan-busy" => http::json(200, &json!({"scan_busy": self.set_switch(&r, |s| &mut s.scan_busy)})),
            "/qa/artwork" => self.set_artwork(&r),
            "/qa/broken" => http::json(200, &json!({"broken": self.set_switch(&r, |s| &mut s.broken)})),
            "/qa/themes" => {
                let mut s = self.lock();
                s.silent = r.param("silent").unwrap_or_default().split(',').filter(|x| !x.is_empty()).map(str::to_string).collect();
                http::json(200, &json!({"silent": s.silent}))
            }
            "/qa/portraits" => {
                let mut s = self.lock();
                let list = |k: &str| r.param(k).unwrap_or_default().split(',').filter(|x| !x.is_empty()).map(str::to_string).collect();
                (s.faceless, s.lost) = (list("none"), list("lost"));
                http::json(200, &json!({"none": s.faceless, "lost": s.lost}))
            }
            "/qa/server" => {
                let mut s = self.lock();
                (s.server, s.log, s.log_newest) = (r.flag("on"), r.number("log").unwrap_or(0), r.number("newest").unwrap_or_else(now_ms));
                http::json(200, &json!({"server": s.server, "log": s.log, "newest_ms": s.log_newest}))
            }
            "/qa/quick" => {
                let mut s = self.lock();
                if r.has("on") {
                    s.quick_off = !r.flag("on");
                }
                http::json(200, &json!({"on": !s.quick_off, "codes": s.quick.iter().map(Quick::json).collect::<Vec<_>>()}))
            }
            "/qa/quick/approve" => self.quick_approve(&r),
            "/qa/quick/age" => {
                let by = r.number("ms").unwrap_or(0);
                for q in self.lock().quick.iter_mut() {
                    q.added -= by;
                    q.approved.iter_mut().for_each(|a| a.0 -= by);
                }
                http::json(200, &json!({"ok": true}))
            }
            // Jellyfin.
            "/Users/AuthenticateByName" => self.sign_in(&r),
            "/QuickConnect/Enabled" => self.answer(&r, &json!(!self.lock().quick_off)),
            "/QuickConnect/Initiate" if r.method == Method::POST => self.quick_begin(&r),
            "/QuickConnect/Connect" => self.quick_state(&r),
            "/Users/AuthenticateWithQuickConnect" if r.method == Method::POST => self.quick_sign_in(&r),
            "/Sessions/Logout" => self.sign_out(&r),
            "/Auth/Keys" => self.api_keys(&r),
            "/Sessions" => self.sessions(&r),
            "/System/Info/Public" => self.answer(&r, &self.info),
            // The full /System/Info, as an API key is answered, carries the server's folders; the public one does not.
            "/System/Info" => {
                let mut info = self.info.clone();
                for (k, v) in [("ProgramDataPath", "/config"), ("CachePath", "/cache"), ("LogPath", "/config/log"), ("TranscodingTempPath", "/config/data/transcodes")] {
                    info[k] = v.into();
                }
                self.answer(&r, &info)
            }
            "/Users" => self.answer(&r, &Value::Array(self.lock().users.iter().filter(|u| !u.gone).map(User::json).collect())),
            "/ScheduledTasks" => self.answer(&r, &Value::Array(self.scheduled_tasks(r.param("isHidden").as_deref() != Some("false")))),
            "/Plugins" if self.lock().server => self.answer(&r, &plugins()),
            "/Plugins" => self.answer(&r, &json!([])),
            "/Devices" if self.lock().server => self.answer(&r, &json!({"Items": devices(), "TotalRecordCount": 3})),
            "/System/Info/Storage" if self.lock().server => self.answer(&r, &storage()),
            "/System/ActivityLog/Entries" if self.lock().server => {
                let (n, newest) = { let s = self.lock(); (s.log, s.log_newest) };
                self.answer(&r, &activity_log(n, newest, &r))
            }
            // A Jellyfin with no libraries set up yet, which is what the first-run stage points finstats at,
            // and a real state for a brand-new server. Every other stage seeds the library into the database.
            "/Library/VirtualFolders" => self.answer(&r, &json!([])),
            // What was saved since, in the library asked about, as a real Jellyfin answers it: per ParentId.
            // People are in no library: asked for by type, as a real Jellyfin answers them.
            "/Items" if r.has("MinDateLastSaved") => {
                let parent = r.param("ParentId").unwrap_or_default();
                let people = r.param("IncludeItemTypes").as_deref() == Some("Person");
                let items: Vec<Value> = self.lock().artwork.iter()
                    .filter(|it| if people { it["Type"].as_str() == Some("Person") } else { it["Type"].as_str() != Some("Person") && it["ParentId"].as_str() == Some(parent.as_str()) })
                    .cloned().collect();
                self.answer(&r, &json!({"Items": items}))
            }
            // People's provider ids, asked for by id.
            "/Items" if r.has("Ids") && !r.has("ParentId") && r.param("Fields").is_some_and(|f| f.contains("ProviderIds")) => {
                let items: Vec<Value> = r.param("Ids").unwrap_or_default().split(',').filter(|x| !x.is_empty())
                    .map(|id| json!({"Id": id, "Type": "Person", "ProviderIds": {"Tvdb": format!("tv{id}"), "Tmdb": ""}})).collect();
                self.answer(&r, &json!({"Items": items, "TotalRecordCount": items.len()}))
            }
            "/Items/RemoteSearch/Person" if r.method == Method::POST => {
                let body = r.json().unwrap_or_default();
                let (id, name) = (body["ItemId"].as_str().unwrap_or_default().to_string(), body["SearchInfo"]["Name"].as_str().unwrap_or_default().to_string());
                let namesake = json!({"Name": name, "ProviderIds": {"Tvdb": "someone-else"}, "ImageUrl": "https://artworks.example/namesake.jpg", "SearchProviderName": "TheTVDB"});
                let found = if self.lock().lost.iter().any(|x| *x == id) { json!([namesake]) }
                    else { json!([namesake, {"Name": name, "ProviderIds": {"Tvdb": format!("tv{id}")}, "ImageUrl": format!("https://artworks.example/{id}.jpg"), "SearchProviderName": "TheTVDB"}]) };
                self.answer(&r, &found)
            }
            p if p.starts_with("/Items/") && p.ends_with("/RemoteImages") => {
                let id = p.trim_start_matches("/Items/").trim_end_matches("/RemoteImages");
                let images = if self.lock().faceless.iter().any(|x| x == id) { json!([]) }
                    else { json!([{"ProviderName": "TheMovieDb", "Url": format!("https://image.example/{id}.jpg"), "Type": "Primary"}]) };
                self.answer(&r, &json!({"Images": images, "TotalRecordCount": images.as_array().map_or(0, Vec::len), "Providers": ["TheMovieDb"]}))
            }
            p if r.method == Method::POST && p.starts_with("/Items/") && p.ends_with("/RemoteImages/Download") => {
                let id = p.trim_start_matches("/Items/").trim_end_matches("/RemoteImages/Download").to_string();
                if r.param("Type").as_deref() != Some("Primary") || r.param("ImageUrl").is_none() {
                    return http::empty(400);
                }
                let mut s = self.lock();
                s.artwork.retain(|it| it["Id"].as_str() != Some(id.as_str()));
                s.artwork.push(json!({"Id": id, "Type": "Person", "Name": "Somebody", "ImageTags": {"Primary": "fetched"}}));
                http::empty(204)
            }
            p if self.lock().broken && (p.contains("/Images/") || p.ends_with("/ThemeSongs") || p.starts_with("/Audio/")) => http::empty(500),
            p if p.starts_with("/Items/") && p.contains("/Images/") => self.picture(p),
            // NO_FACES=1: nobody has a picture, for the documentation's screenshots, where this one is a blue square.
            p if p.starts_with("/Users/") && p.ends_with("/Images/Primary") && switch("NO_FACES") => http::empty(404),
            p if p.starts_with("/Users/") && p.ends_with("/Images/Primary") => http::respond(200, &[("content-type", "image/png")], a_picture()),
            p if p.starts_with("/Items/") && p.ends_with("/ThemeSongs") => {
                let id = p.trim_start_matches("/Items/").trim_end_matches("/ThemeSongs");
                let items = if self.lock().silent.iter().any(|x| x == id) { json!([]) } else { json!([{"Id": theme_of(id), "Type": "Audio", "Name": "Theme"}]) };
                self.answer(&r, &json!({"OwnerId": id, "Items": items, "TotalRecordCount": items.as_array().map_or(0, Vec::len)}))
            }
            p if p.starts_with("/Audio/") && p.ends_with("/stream") => http::respond(200, &[("content-type", "audio/wav")], silent_wav()),
            "/Items" | "/Devices" | "/System/ActivityLog/Entries" => self.answer(&r, &nothing_listed()),
            p if p.starts_with("/Users/") && p.ends_with("/Items") => self.answer(&r, &nothing_listed()),
            _ => http::empty(404),
        }
    }

    /// A Jellyfin answer: JSON, compressed when asked.
    fn answer(&self, r: &Req, body: &Value) -> Response<Body> {
        http::encoded(r, self.sw.coding, 200, &[JSON], body.to_string().into_bytes())
    }

    /// Sets a runtime switch from `?on=1` (anything else is off) and says where it now stands.
    fn set_switch(&self, r: &Req, which: impl FnOnce(&mut State) -> &mut bool) -> bool {
        let mut s = self.lock();
        let switch = which(&mut s);
        *switch = r.flag("on");
        *switch
    }

    /// Somebody new on the server (/qa/newcomer?name=…), as a viewer its administrator has just made.
    fn newcomer(&self, r: &Req) -> Response<Body> {
        let Some(name) = r.param("name").filter(|name| !name.is_empty()) else { return http::empty(400) };
        let mut s = self.lock();
        if !s.users.iter().any(|u| u.name == name) {
            let (last_login, last_activity) = s.users.first().map(|u| (u.last_login.clone(), u.last_activity.clone())).unwrap_or_default();
            s.users.push(User { name: Box::leak(name.into_boxed_str()), admin: false, disabled: false, gone: false, folders: None, remote: true, last_login, last_activity });
        }
        http::json(200, &json!({"users": s.users.len()}))
    }

    fn policy(&self, r: &Req) -> Response<Body> {
        let mut s = self.lock();
        let Some(user) = r.param("name").and_then(|name| s.users.iter_mut().find(|u| u.name == name)) else { return http::empty(404) };
        for (param, field) in [("admin", &mut user.admin), ("disabled", &mut user.disabled), ("gone", &mut user.gone), ("remote", &mut user.remote)] {
            if r.has(param) {
                *field = r.flag(param);
            }
        }
        // `folders=<id>,<id>` keeps them to those libraries; `folders=all` opens every one again.
        if let Some(list) = r.param("folders") {
            user.folders = (list != "all").then(|| list.split(',').filter(|s| !s.is_empty()).map(str::to_string).collect());
        }
        let mut out = user.json();
        out["gone"] = user.gone.into();
        http::json(200, &out)
    }

    fn set_extra(&self, r: &Req) -> Response<Body> {
        let mut s = self.lock();
        s.extra = match r.json() {
            Some(Value::Array(list)) => list,
            _ => Vec::new(), // anything but a list clears them
        };
        http::json(200, &json!({"extra": s.extra.len()}))
    }

    fn set_artwork(&self, r: &Req) -> Response<Body> {
        let mut s = self.lock();
        s.artwork = match r.json() {
            Some(Value::Array(list)) => list,
            _ => Vec::new(),
        };
        http::json(200, &json!({"artwork": s.artwork.len()}))
    }

    /// A picture of an item whose artwork was "replaced" (`/qa/artwork`); every other one is not there.
    fn picture(&self, path: &str) -> Response<Body> {
        let id = path.trim_start_matches("/Items/").split('/').next().unwrap_or_default();
        if !self.lock().artwork.iter().any(|it| it["Id"].as_str() == Some(id)) {
            return http::empty(404);
        }
        http::respond(200, &[("content-type", "image/png")], a_picture())
    }

    /// `{"n": N, "items": [ids]}`. A body without a whole `n` ends the crowd; one without `items` keeps the last ones.
    fn set_crowd(&self, r: &Req) -> Response<Body> {
        let sent = r.json().unwrap_or_default();
        let mut s = self.lock();
        s.crowd.size = sent["n"].as_u64().unwrap_or(0) as usize;
        if let Some(items) = sent["items"].as_array() {
            // Written as JSON strings: an id that is not a string is the text of it.
            s.crowd.items = items.iter().map(|id| Value::from(id.as_str().map_or_else(|| id.to_string(), str::to_string)).to_string()).collect();
        }
        s.crowd.since = Instant::now();
        http::json(200, &json!({"n": s.crowd.size}))
    }

    /// When finstats read a crowd, in ms since the epoch: every read at or after `?since=` (default: all of them).
    fn crowd_reads(&self, r: &Req) -> Response<Body> {
        let since: i64 = r.number("since").unwrap_or(0);
        http::json(200, &json!(self.lock().crowd_reads.iter().filter(|&&t| t >= since).collect::<Vec<_>>()))
    }

    /// The requests from the `?since=`th on (default: all of them), and how many there are.
    fn requests_since(&self, r: &Req) -> Response<Body> {
        let since: usize = r.number("since").unwrap_or(0);
        let s = self.lock();
        http::json(200, &json!({"total": s.requests.len(), "requests": s.requests.get(since..).unwrap_or_default()}))
    }

    fn logins(&self) -> Response<Body> {
        let s = self.lock();
        let keys: Vec<Value> = s.keys.iter().map(ApiKey::json).collect();
        http::json(200, &json!({"handedOut": s.handed_out, "loggedOut": s.logged_out, "asked": s.asked_to_sign_in, "keys": keys, "password": PASSWORD}))
    }

    fn sign_in(&self, r: &Req) -> Response<Body> {
        let sent = r.json().unwrap_or_default();
        let field = |k: &str| sent[k].as_str().unwrap_or_default();
        let mut s = self.lock();
        s.asked_to_sign_in += 1;
        // Like Jellyfin's own lookup, the name is matched without regard to case: "MARIA" signs in as maria.
        let user = s.users.iter().find(|u| !u.gone && u.name.eq_ignore_ascii_case(field("Username")));
        // A real Jellyfin gives the same 401 for an unknown name and a wrong password: no user enumeration.
        let Some(user) = user.filter(|u| !u.disabled && field("Pw") == PASSWORD) else { return http::respond(401, &[JSON], r#"{"error":"no"}"#) };
        let token = http::random_hex(16);
        let body = json!({"User": user.json(), "AccessToken": token, "SessionInfo": {"Id": hid(&format!("login{}", user.name))}});
        if let Some(d) = device(r) {
            s.devices.insert(token.clone(), d);
        }
        s.handed_out.push(token);
        http::json(200, &body)
    }

    fn quick_begin(&self, r: &Req) -> Response<Body> {
        let says = |key: &str| Regex::new(&format!(r#"\b{key}="([^"]+)""#)).expect("a valid pattern").captures(r.header("authorization").unwrap_or_default()).map(|c| c[1].to_string());
        // ArgumentException.ThrowIfNullOrEmpty, for each of the four, comes before the look at the switch.
        let (Some(client), Some(device), Some(id), Some(version)) = (says("Client"), says("Device"), says("DeviceId"), says("Version")) else { return http::empty(400) };
        let mut s = self.lock();
        if s.quick_off {
            return http::respond(401, &[JSON], r#""Quick connect is disabled""#);
        }
        let q = Quick {
            secret: http::random_hex(32).to_uppercase(),
            code: (100_000 + u32::from_str_radix(&http::random_hex(4), 16).unwrap_or(0) % 900_000).to_string(),
            added: now_ms(), device: id.clone(), approved: None,
            client: json!({"DeviceId": id, "DeviceName": device, "AppName": client, "AppVersion": version}),
        };
        let body = q.json();
        s.quick.push(q);
        drop(s);
        self.answer(r, &body)
    }

    fn quick_state(&self, r: &Req) -> Response<Body> {
        let s = self.lock();
        if s.quick_off {
            return http::respond(401, &[JSON], r#""Quick connect is disabled""#);
        }
        // An approved request stays to be looked at for a minute more than an unapproved one.
        let found = s.quick.iter().find(|q| Some(&q.secret) == r.param("secret").as_ref() && q.approved.as_ref().map_or(q.added, |a| a.0 + 60_000) > now_ms() - QUICK_MS).map(Quick::json);
        drop(s);
        found.map_or_else(|| http::respond(404, &[JSON], r#""Unknown secret""#), |v| self.answer(r, &v))
    }

    fn quick_approve(&self, r: &Req) -> Response<Body> {
        let mut guard = self.lock();
        let s = &mut *guard;
        let Some(user) = s.users.iter().find(|u| !u.gone && !u.disabled && Some(u.name) == r.param("name").as_deref()) else { return http::empty(403) };
        let (name, who) = (user.name, user.json());
        let Some(at) = s.quick.iter().position(|q| Some(&q.code) == r.param("code").as_ref() && q.added > now_ms() - QUICK_MS && !s.quick_off) else { return http::empty(404) };
        if s.quick[at].approved.is_some() {
            return http::empty(500);
        }
        let device = s.quick[at].device.clone();
        for q in s.quick.iter().filter(|q| q.device == device) {
            if let Some((_, _, signed_in)) = q.approved.as_ref().filter(|a| a.1 == name) {
                s.logged_out.extend(signed_in["AccessToken"].as_str().map(str::to_string));
            }
        }
        let token = http::random_hex(16);
        s.handed_out.push(token.clone());
        s.quick[at].approved = Some((now_ms(), name, json!({"User": who, "AccessToken": token, "SessionInfo": {"Id": hid(&format!("quick{name}"))}})));
        http::json(200, &json!(true))
    }

    fn quick_sign_in(&self, r: &Req) -> Response<Body> {
        let sent = r.json().unwrap_or_default();
        let s = self.lock();
        if s.quick_off {
            return http::respond(401, &[JSON], r#""Quick connect is disabled""#);
        }
        let found = s.quick.iter().find(|q| sent["Secret"].as_str() == Some(&q.secret)).and_then(|q| q.approved.as_ref()).filter(|a| a.0 > now_ms() - QUICK_MS).map(|a| a.2.clone());
        drop(s);
        found.map_or_else(|| http::empty(404), |v| self.answer(r, &v))
    }

    fn sign_out(&self, r: &Req) -> Response<Body> {
        if let Some(t) = token(r) {
            let mut s = self.lock();
            if let Some(d) = s.devices.remove(&t) {
                let _ = self.signed_out.send(d); // nobody listening is nobody to end
            }
            s.logged_out.push(t);
        }
        http::empty(204)
    }

    // The wizard's last step: finstats asks Jellyfin for an API key of its own rather than being given one.
    fn api_keys(&self, r: &Req) -> Response<Body> {
        let mut s = self.lock();
        if !token(r).is_some_and(|t| s.handed_out.contains(&t)) {
            return http::empty(401);
        }
        if r.method == Method::POST {
            let app = r.given("app").unwrap_or_else(|| "?".into());
            s.keys.push(ApiKey { app, token: format!("qa-made-key-{}", http::random_hex(6)) });
            return http::empty(204);
        }
        let keys: Vec<Value> = s.keys.iter().map(ApiKey::json).collect();
        let count = keys.len();
        http::json(200, &json!({"Items": keys, "TotalRecordCount": count}))
    }

    fn sessions(&self, r: &Req) -> Response<Body> {
        let (list, crowd) = {
            let mut s = self.lock();
            s.asked += 1;
            let list = self.live_sessions(&mut s);
            if s.crowd.size > 0 {
                push_capped(&mut s.crowd_reads, now_ms(), 10_000);
            }
            (list, (s.crowd.size > 0).then(|| s.crowd.clone()))
        };
        match crowd {
            Some(crowd) => send_crowd(list, crowd),
            None => self.answer(r, &Value::Array(list)),
        }
    }

    /// The two plays that are always on, positions moving with the clock.
    fn playing(&self) -> [Value; 2] {
        let ms = self.started.elapsed().as_millis() as i64;
        let position = |from_s: i64| (from_s * 1000 + ms) * TICKS_PER_MS;
        let low = hid("sLow Orbit");
        [
            json!({"Id": hid("sess1"), "UserId": hid("ualex"), "UserName": "alex", "Client": "Jellyfin Android TV", "DeviceName": "Living Room TV",
                "DeviceId": hid("alexLiving Room TV"), "ApplicationVersion": "0.18.4", "RemoteEndPoint": "192.168.1.23",
                "NowPlayingItem": {"Id": hid(&format!("{low}s2e5")), "Name": "Episode 5", "Type": "Episode", "SeriesId": &low, "SeriesName": "Low Orbit",
                    "SeasonId": hid(&format!("{low}s2")), "ParentIndexNumber": 2, "IndexNumber": 5, "RunTimeTicks": 3180 * TICKS_PER_S, "Container": "mkv",
                    "MediaStreams": streams("hevc", 2160, "truehd", 8, "HDR10")},
                "PlayState": {"PositionTicks": position(1312), "IsPaused": false, "PlayMethod": "DirectPlay", "AudioStreamIndex": 1, "SubtitleStreamIndex": -1}}),
            json!({"Id": hid("sess2"), "UserId": hid("umaria"), "UserName": "maria", "Client": "Jellyfin Web", "DeviceName": "Chrome",
                "DeviceId": hid("mariaChrome"), "ApplicationVersion": "10.11.0", "RemoteEndPoint": "203.0.113.41",
                "NowPlayingItem": {"Id": hid("mGlasshouse"), "Name": "Glasshouse", "Type": "Movie", "RunTimeTicks": 6300 * TICKS_PER_S, "Container": "mkv",
                    "MediaStreams": streams("hevc", 1080, "eac3", 6, "SDR")},
                "PlayState": {"PositionTicks": position(2745), "IsPaused": false, "PlayMethod": "Transcode", "AudioStreamIndex": 1, "SubtitleStreamIndex": 2},
                "TranscodingInfo": {"AudioCodec": "aac", "VideoCodec": "h264", "Container": "ts", "IsVideoDirect": false, "IsAudioDirect": false, "Bitrate": 8_000_000,
                    "CompletionPercentage": 61, "Width": 1920, "Height": 1080, "AudioChannels": 2, "HardwareAccelerationType": "nvenc",
                    "TranscodeReasons": ["VideoCodecNotSupported", "AudioCodecNotSupported"]}}),
        ]
    }

    /// The session list as Jellyfin would give it now.
    fn live_sessions(&self, s: &mut State) -> Vec<Value> {
        if s.ended || s.idle {
            return Vec::new();
        }
        let mut list: Vec<Value> = self.playing().into_iter().chain(s.extra.iter().cloned()).collect();
        if self.sw.settles_after.is_some_and(|after| self.started.elapsed() > after) {
            for session in list.iter_mut().filter(|x| x.get("TranscodingInfo").is_some_and(|t| !t.is_null())) {
                if let Some(state) = play_state(session) {
                    state.insert("PlayMethod".into(), json!("DirectPlay"));
                }
            }
        }
        if !s.paused {
            s.frozen.clear();
            for session in &list {
                if let (Some(id), Some(at)) = (id_key(session), session.pointer("/PlayState/PositionTicks").filter(|p| !p.is_null())) {
                    s.frozen.insert(id, at.clone());
                }
            }
            return list;
        }
        // PAUSED_CHATTY=1: a client that keeps reporting itself while paused (a browser does), so the list
        // differs every time Jellyfin looks and the pushes never stop. That is what stopped the safety read
        // from ever falling in 1.4.9: it waited for silence that never came.
        let chat = self.sw.paused_chatty.then(|| now_ms().to_string());
        for session in &mut list {
            let frozen = id_key(session).and_then(|id| s.frozen.get(&id)).cloned();
            let Some(state) = play_state(session) else { continue };
            if let Some(chat) = &chat {
                state.insert("PlaySessionId".into(), json!(chat));
            }
            state.insert("IsPaused".into(), json!(true));
            if let Some(at) = frozen {
                state.insert("PositionTicks".into(), at);
            }
        }
        list
    }

    // Jellyfin's own scheduled tasks, as its dashboard reports them: one idle, one running with a percentage
    // that climbs (half a percent a second, so an estimate can be measured from it), one that has never run,
    // one from a pretend plugin (no key finstats knows, but a description of its own) and one Jellyfin hides.
    fn scheduled_tasks(&self, with_hidden: bool) -> Vec<Value> {
        let now = now_ms();
        let ago = |s: i64| iso(now - s * 1000);
        // A percentage that climbs and never wraps: a run that went 88% → 4% would be a *new run*, which is
        // exactly what finstats concludes, and a mock that does it every ninety seconds fails a check at random.
        // TASKS_STUCK=1 holds it at 90%: a run that has stopped moving.
        let progress = if self.sw.tasks_stuck { 90.0 } else { (self.started.elapsed().as_secs_f64() / 2.0).min(99.0) };
        let hours = |h: i64| h * 3600 * TICKS_PER_S;
        let tasks = [
            if self.lock().scan_busy {
                json!({"Id": "task-library", "Key": "RefreshLibrary", "Name": "Scan Media Library", "Category": "Library", "State": "Idle", "IsHidden": false,
                    "Description": "Scans your media library for new files and refreshes metadata.",
                    "Triggers": [{"Type": "IntervalTrigger", "IntervalTicks": hours(1)}],
                    "LastExecutionResult": {"Status": "Completed", "StartTimeUtc": ago(1500), "EndTimeUtc": ago(300)}})
            } else {
                json!({"Id": "task-library", "Key": "RefreshLibrary", "Name": "Scan Media Library", "Category": "Library", "State": "Idle", "IsHidden": false,
                    "Description": "Scans your media library for new files and refreshes metadata.",
                    "Triggers": [{"Type": "DailyTrigger", "TimeOfDayTicks": hours(3)}, {"Type": "IntervalTrigger", "IntervalTicks": hours(12)}],
                    "LastExecutionResult": {"Status": "Completed", "StartTimeUtc": ago(3600), "EndTimeUtc": ago(3400)}})
            },
            json!({"Id": "task-segments", "Key": "MediaSegmentDetect", "Name": "Detect and Analyze Media Segments", "Category": "Library",
                "State": "Running", "IsHidden": false, "CurrentProgressPercentage": number(progress),
                "Description": "", "Triggers": [{"Type": "StartupTrigger"}],
                "LastExecutionResult": {"Status": "Completed", "StartTimeUtc": ago(90_000), "EndTimeUtc": ago(86_400)}}),
            json!({"Id": "task-trickplay", "Key": "RefreshTrickplayImages", "Name": "Generate Trickplay Images", "Category": "Library", "State": "Idle",
                "IsHidden": false, "Triggers": [{"Type": "DailyTrigger", "TimeOfDayTicks": hours(2)}], "LastExecutionResult": {}}),
            json!({"Id": "task-plugin", "Key": "QaPluginThing", "Name": "Tidy the widgets", "Category": "Plugin", "State": "Idle", "IsHidden": false,
                "Description": "Tidies the widgets, whatever they are.", "Triggers": [{"Type": "IntervalTrigger", "IntervalTicks": 900 * TICKS_PER_S}],
                "LastExecutionResult": {"Status": "Failed", "ErrorMessage": "The widgets refused", "StartTimeUtc": ago(700), "EndTimeUtc": ago(690)}}),
            json!({"Id": "task-hidden", "Key": "CleanCache", "Name": "Clean Cache Directory", "Category": "Maintenance", "State": "Idle", "IsHidden": true,
                "Triggers": [{"Type": "IntervalTrigger", "IntervalTicks": hours(24)}],
                "LastExecutionResult": {"Status": "Completed", "StartTimeUtc": ago(7200), "EndTimeUtc": ago(7190)}}),
        ];
        // TASKS_QUIET=1: nothing running at all.
        tasks.into_iter().filter(|t| (with_hidden || t["IsHidden"] == false) && !(self.sw.tasks_quiet && t["State"] != "Idle")).collect()
    }

    // ------------------------------------------------------------ the socket

    fn upgrade(self: Arc<Self>, mut req: Request<Incoming>) -> Response<Body> {
        if http::url_of(&req).path() != "/socket" || self.sw.socket_off {
            return http::respond(404, &[("connection", "close")], Bytes::new()); // not found, and the connection is over
        }
        let key = req.headers().get("sec-websocket-key").map(|v| v.as_bytes().to_vec()).unwrap_or_default();
        let accept = base64::engine::general_purpose::STANDARD.encode(Sha1::new().chain_update(key).chain_update(GUID).finalize());
        let own = req.headers().get("authorization").and_then(|v| v.to_str().ok()).and_then(device_in);
        let on = hyper::upgrade::on(&mut req);
        tokio::spawn(async move {
            let Ok(upgraded) = on.await else { return };
            let io = TokioIo::new(upgraded);
            match self.sw.socket_die {
                Some(after) => drop(tokio::time::timeout(after, self.socket(io, own)).await), // the connection is cut, not closed politely
                None => self.socket(io, own).await,
            }
        });
        http::respond(101, &[("upgrade", "websocket"), ("connection", "Upgrade"), ("sec-websocket-accept", &accept)], Bytes::new())
    }

    async fn socket<S: AsyncRead + AsyncWrite + Unpin>(&self, mut io: S, own: Option<String>) {
        if io.write_all(&frame(&json!({"MessageType": "ForceKeepAlive", "Data": 60}).to_string())).await.is_err() {
            return;
        }
        let mut feed = Feed::default();
        let mut sub = Subscription { more: self.sw.socket_leftover, ..Subscription::default() };
        let mut buf = vec![0u8; 64 * 1024];
        let close_after = self.sw.socket_close;
        let closing = async move {
            match close_after {
                Some(after) => tokio::time::sleep(after).await,
                None => std::future::pending().await,
            }
        };
        tokio::pin!(closing);
        let mut signed_out = self.signed_out.subscribe();
        loop {
            let out: Vec<Vec<u8>> = tokio::select! {
                read = io.read(&mut buf) => match read {
                    Ok(0) | Err(_) => return,
                    Ok(n) => self.hear(&buf[..n], &mut sub),
                },
                is_answer = sub.due() => self.push(&mut feed, is_answer).map(|f| vec![f; 1 + sub.more]).unwrap_or_default(),
                Ok(device) = signed_out.recv() => match own.as_deref() == Some(device.as_str()) {
                    true => return,
                    false => continue,
                },
                () = &mut closing => {
                    // A Close frame with status 1001 (going away), as a server shutting down says goodbye.
                    let _ = io.write_all(&[0x88, 0x02, 0x03, 0xE9]).await;
                    return;
                }
            };
            for f in out {
                if io.write_all(&f).await.is_err() {
                    return;
                }
            }
        }
    }

    /// What finstats said, and the frames that answer it.
    fn hear(&self, bytes: &[u8], sub: &mut Subscription) -> Vec<Vec<u8>> {
        if self.sw.socket_silent {
            return Vec::new(); // accepts, subscribes to nothing, answers nothing
        }
        let mut replies = Vec::new();
        for text in unmask(bytes) {
            let message: Value = serde_json::from_str(&text).unwrap_or_default();
            match message["MessageType"].as_str() {
                Some("SessionsStart") => sub.start(),
                Some("SessionsStop") => sub.stop(),
                Some("KeepAlive") => replies.push(frame(&json!({"MessageId": http::random_uuid(), "MessageType": "KeepAlive"}).to_string())),
                _ => {}
            }
        }
        replies
    }

    // Jellyfin looks every <period> and sends only what differs, which is the whole reason an idle
    // server is silent: the same empty list twice is nothing to say. A play is never silent, because a
    // position moves. `is_answer` is the list that answers the subscription itself, sent whatever it says.
    fn push(&self, feed: &mut Feed, is_answer: bool) -> Option<Vec<u8>> {
        let mut s = self.lock();
        let list = self.live_sessions(&mut s);
        // A real Jellyfin answers SessionsStart with the list as it stands, empty or not, in about no time
        // (measured: "0.0s after subscribing, 0 loaded"). SUBSCRIBE_MUTE=1 is the server that does not:
        // seen once, cause never established, and the reason finstats must never take silence for a verdict.
        if self.sw.subscribe_mute && !feed.ever && list.is_empty() {
            return None;
        }
        let list = if self.sw.socket_lie {
            list.into_iter().map(|mut x| {
                if let Some(item) = x["NowPlayingItem"].as_object_mut() {
                    item.remove("MediaStreams");
                }
                x
            }).collect()
        } else {
            list
        };
        let data = if self.sw.socket_garble { json!("not a list of sessions") } else { Value::Array(list) };
        let body = json!({"MessageType": "Sessions", "Data": if self.sw.socket_camel { camel(data) } else { data }}).to_string();
        if !is_answer && feed.last.as_deref() == Some(body.as_str()) {
            return None;
        }
        feed.ever = true;
        s.pushed += 1;
        let out = frame(&body);
        feed.last = Some(body);
        Some(out)
    }
}

/// What one connection has pushed: the last list, and whether it ever pushed one.
#[derive(Default)]
struct Feed {
    last: Option<String>,
    ever: bool,
}

// Like the real thing. `SessionsStart` means "the list now, then look again every <period> ms and
// send it if it differs": a server with nothing playing therefore says nothing for hours, and one
// with something playing says something every period, because a position never stops moving.
// `SessionsStop` ends that until asked again. The connection itself stays up either way.
// The answer to `SessionsStart` is *scheduled*, not written on the spot: a real Jellyfin hands the
// first list to its own timer, so a `SessionsStop` arriving a moment later cancels it before it is
// ever sent. Answering synchronously is what hid the 1.4.6 latch from this suite: the code
// unsubscribed immediately after subscribing and still got its list, which on the real server it
// never would have.
#[derive(Default)]
struct Subscription {
    answer: Option<Pin<Box<Sleep>>>,
    every: Option<Interval>,
    /// Jellyfin keeps a list (`BasePeriodicWebSocketListener`): each `SessionsStart` adds one, beside those there are, and
    /// each sends for itself; a `SessionsStop` takes away the first. These are the ones beyond one.
    more: usize,
}

impl Subscription {
    const ANSWER_AFTER: Duration = Duration::from_millis(60);
    const PERIOD: Duration = Duration::from_millis(1500);

    /// A second `SessionsStart` reschedules the answer, keeps the period already running, and is one more to send to.
    fn start(&mut self) {
        self.more += usize::from(self.every.is_some());
        self.answer = Some(Box::pin(tokio::time::sleep(Self::ANSWER_AFTER)));
        self.every.get_or_insert_with(|| {
            let mut every = tokio::time::interval_at(Instant::now() + Self::PERIOD, Self::PERIOD);
            every.set_missed_tick_behavior(MissedTickBehavior::Delay);
            every
        });
    }

    fn stop(&mut self) {
        match self.more.checked_sub(1) {
            Some(left) => self.more = left,
            None => *self = Subscription::default(),
        }
    }

    /// Waits for the next look: `true` for the answer to the subscription, `false` for a periodic one.
    /// Never ready while nothing is subscribed.
    async fn due(&mut self) -> bool {
        tokio::select! {
            () = elapsed(&mut self.answer) => { self.answer = None; true }
            () = ticked(&mut self.every) => false,
        }
    }
}

async fn elapsed(timer: &mut Option<Pin<Box<Sleep>>>) {
    match timer {
        Some(t) => t.await,
        None => std::future::pending().await,
    }
}

async fn ticked(timer: &mut Option<Interval>) {
    match timer {
        Some(t) => drop(t.tick().await),
        None => std::future::pending().await,
    }
}

/// A session's key in `State::frozen`: its Id, as JSON.
fn id_key(session: &Value) -> Option<String> {
    session.get("Id").map(Value::to_string)
}

fn token(r: &Req) -> Option<String> {
    TOKEN.captures(r.header("authorization")?).map(|c| c[1].to_string())
}

fn device(r: &Req) -> Option<String> {
    device_in(r.header("authorization")?)
}

fn device_in(authorization: &str) -> Option<String> {
    DEVICE.captures(authorization).map(|c| c[1].to_string())
}

/// Plugins as Jellyfin lists them; one of them switched off, as a real server often has.
fn plugins() -> Value {
    json!([
        {"Name": "Open Subtitles", "Version": "20.0.0.0", "Status": "Active", "Description": "Download subtitles for your media", "Id": hid("plugin-subs")},
        {"Name": "Trakt", "Version": "25.0.0.0", "Status": "Disabled", "Description": "Record your watches on trakt.tv", "Id": hid("plugin-trakt")},
    ])
}

/// Devices as /Devices lists them: every device that ever signed in. One renamed by its owner (CustomName wins),
/// one with a user id written the way Jellyfin writes it (dashes, capitals), one that never says who used it last.
fn devices() -> Value {
    let user = |name: &str| hid(&format!("u{name}"));
    let dashed = |id: String| format!("{}-{}-{}-{}-{}", &id[0..8], &id[8..12], &id[12..16], &id[16..20], &id[20..]).to_uppercase();
    json!([
        {"Id": "qa-device-tv", "Name": "Samsung TV", "CustomName": "Living room", "AppName": "Jellyfin for Tizen", "AppVersion": "1.2.3",
         "LastUserId": user("alex"), "LastUserName": "alex", "DateLastActivity": "2026-01-02T20:00:00.0000000Z"},
        {"Id": "qa-device-phone", "Name": "Pixel 9", "AppName": "Findroid", "AppVersion": "0.15.1",
         "LastUserId": dashed(user("maria")), "LastUserName": "maria", "DateLastActivity": "2026-01-03T08:30:00Z"},
        {"Id": "qa-device-orphan", "Name": "Old tablet", "AppName": "Jellyfin Web", "AppVersion": "10.8.13"},
    ])
}

/// /System/Info/Storage (10.11+): every library's folders and the server's own, with one folder whose sizes cannot be
/// true (a network share that answers -1), which must be left out rather than drawn as a disk of minus one byte.
fn storage() -> Value {
    let folder = |path: &str, free: i64, used: i64| json!({"Path": path, "FreeSpace": free, "UsedSpace": used, "StorageType": "ext4", "DeviceId": "sda1"});
    json!({
        "ProgramDataFolder": folder("/config", 400_000_000_000, 12_000_000_000),
        "CacheFolder": folder("/cache", 400_000_000_000, 3_000_000_000),
        "TranscodingTempFolder": folder("/config/data/transcodes", 400_000_000_000, 0),
        "InternalMetadataFolder": folder("/config/metadata", 400_000_000_000, 8_000_000_000),
        "LogFolder": folder("/config/log", 400_000_000_000, 50_000_000),
        "WebFolder": folder("/jellyfin/jellyfin-web", 400_000_000_000, 90_000_000),
        "Libraries": [
            {"Id": hid("lib-films"), "Name": "Films", "Folders": [folder("/media/films", 1_200_000_000_000, 6_800_000_000_000)]},
            {"Id": hid("lib-shows"), "Name": "Shows", "Folders": [folder("/media/shows", 1_200_000_000_000, 9_100_000_000_000), folder("/mnt/share/shows", -1, -1)]},
        ],
    })
}

/// The activity log: `n` entries, the newest at `newest` and one a minute before each, paged by startIndex/limit and
/// cut at minDate as Jellyfin does: newest first, TotalRecordCount counting what minDate leaves.
fn activity_log(n: usize, newest: i64, r: &Req) -> Value {
    let user = |name: &str| hid(&format!("u{name}"));
    let since = r.param("minDate").map(|d| d.chars().take(19).collect::<String>());
    let all: Vec<Value> = (0..n)
        .map(|i| {
            let date = iso(newest - i as i64 * 60_000);
            let id = 700_000 + (n - i) as i64; // older entries have smaller ids, as in Jellyfin's table
            match i % 4 {
                0 => json!({"Id": id, "Name": "alex is online from Living room", "ShortOverview": "IP address: 192.168.1.23", "Type": "SessionStarted",
                            "UserId": user("alex"), "Date": date, "Severity": "Information"}),
                // The server's own doing: Jellyfin writes the empty GUID, dashes and all, which is nobody.
                1 => json!({"Id": id, "Name": "Open Subtitles was updated", "Overview": "Version 20.0.0.0", "Type": "PluginUpdated",
                            "UserId": "00000000-0000-0000-0000-000000000000", "Date": date, "Severity": "Information"}),
                2 => json!({"Id": id, "Name": "maria finished playing Big Buck Bunny", "Type": "VideoPlaybackStopped", "UserId": user("maria"),
                            "ItemId": hid("film-bbb"), "Date": date, "Severity": "Information"}),
                _ => json!({"Id": id, "Name": "Subtitles failed to download from Open Subtitles", "Type": "SubtitleDownloadFailure",
                            "ItemId": hid("film-bbb"), "Date": date, "Severity": "Error"}),
            }
        })
        .filter(|e| since.as_deref().is_none_or(|s| e["Date"].as_str().is_some_and(|d| d[..19] >= *s)))
        .collect();
    let start: usize = r.number("startIndex").unwrap_or(0);
    let limit: usize = r.number("limit").unwrap_or(usize::MAX);
    let page: Vec<Value> = all.iter().skip(start).take(limit).cloned().collect();
    json!({"Items": page, "TotalRecordCount": all.len(), "StartIndex": start})
}

fn nothing_listed() -> Value {
    json!({"Items": [], "TotalRecordCount": 0})
}

fn streams(video: &str, height: i64, audio: &str, channels: i64, range: &str) -> Value {
    let uhd = height == 2160;
    json!([
        {"Type": "Video", "Codec": video, "Width": if uhd { 3840 } else { 1920 }, "Height": height, "VideoRangeType": range,
         "BitRate": if uhd { 24_000_000 } else { 7_000_000 }, "BitDepth": 10, "Index": 0},
        {"Type": "Audio", "Codec": audio, "Channels": channels, "Language": "eng", "IsDefault": true, "Index": 1, "BitRate": 640_000},
        {"Type": "Subtitle", "Codec": "subrip", "Language": "eng", "Index": 2}
    ])
}

/// A session's PlayState, made an object if the client sent something else.
fn play_state(session: &mut Value) -> Option<&mut Map<String, Value>> {
    let state = session.as_object_mut()?.entry("PlayState").or_insert_with(|| json!({}));
    if !state.is_object() {
        *state = json!({});
    }
    state.as_object_mut()
}

/// A number as JSON, a whole one as an integer: finstats reads counts and ticks as integers, and `90.0` is not one.
fn number(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 9e15 { json!(x as i64) } else { json!(x) }
}

/// Every key's first letter made lower case, all the way down.
fn camel(v: Value) -> Value {
    match v {
        Value::Array(a) => Value::Array(a.into_iter().map(camel).collect()),
        Value::Object(o) => Value::Object(o.into_iter().map(|(k, x)| {
            let mut cs = k.chars();
            let key = cs.next().map(|c| c.to_lowercase().chain(cs).collect()).unwrap_or_default();
            (key, camel(x))
        }).collect()),
        other => other,
    }
}

/// The crowd's answer: the ordinary list, then `crowd.size` more sessions, written 2,000 at a time.
fn send_crowd(base: Vec<Value>, crowd: Crowd) -> Response<Body> {
    let (tx, rx) = tokio::sync::mpsc::channel::<Bytes>(4);
    tokio::spawn(async move {
        let mut open = Value::Array(base).to_string();
        open.pop(); // the closing bracket: the crowd goes on after the ordinary sessions
        let mut sep = if open.len() > 1 { "," } else { "" };
        if tx.send(open.into()).await.is_err() {
            return;
        }
        for from in (0..crowd.size).step_by(2000) {
            let ms = crowd.since.elapsed().as_millis() as i64;
            let mut chunk = String::new();
            for i in from..crowd.size.min(from + 2000) {
                chunk.push_str(sep);
                chunk.push_str(&crowd_session(i, &crowd, ms));
                sep = ",";
            }
            if tx.send(chunk.into()).await.is_err() {
                return;
            }
        }
        let _ = tx.send(Bytes::from_static(b"]")).await;
    });
    http::streamed(200, &[JSON], rx)
}

/// Crowd member `i`, `ms` into the crowd. Written by hand: a million of these is the point.
fn crowd_session(i: usize, crowd: &Crowd, ms: i64) -> String {
    let item = crowd.items.get(i % crowd.items.len().max(1)).map_or(r#""""#, String::as_str);
    let position = (((i * 37) % 3000) as i64 * 1000 + ms) * TICKS_PER_MS;
    format!(
        concat!(
            r#"{{"Id":"crowd-{i}","UserId":"{uid}","UserName":"viewer{i}","Client":"Jellyfin Web","DeviceName":"Browser","DeviceId":"crowd-dev-{i}","#,
            r#""ApplicationVersion":"10.11.0","RemoteEndPoint":"192.168.{a}.{b}","NowPlayingItem":{{"Id":{item},"Name":"x","Type":"Movie","#,
            r#""RunTimeTicks":72000000000,"Container":"mkv","MediaStreams":[{{"Type":"Video","Codec":"h264","Width":1920,"Height":1080,"Index":0}},"#,
            r#"{{"Type":"Audio","Codec":"aac","Channels":2,"Index":1,"Language":"eng"}}]}},"PlayState":{{"PositionTicks":{position},"IsPaused":false,"#,
            r#""PlayMethod":"DirectPlay","AudioStreamIndex":1,"SubtitleStreamIndex":-1}}}}"#
        ),
        i = i, uid = hid(&format!("crowd{i}")), a = (i >> 8) & 255, b = i & 255, item = item, position = position
    )
}

/// A text frame. Server frames are never masked.
fn frame(text: &str) -> Vec<u8> {
    let body = text.as_bytes();
    let mut out = Vec::with_capacity(body.len() + 10);
    out.push(0x81);
    match body.len() {
        len @ 0..126 => out.push(len as u8),
        len @ 126..65536 => {
            out.push(126);
            out.extend_from_slice(&(len as u16).to_be_bytes());
        }
        len => {
            out.push(127);
            out.extend_from_slice(&(len as u64).to_be_bytes());
        }
    }
    out.extend_from_slice(body);
    out
}

// Client frames are masked; finstats only ever sends small text ones (SessionsStart, KeepAlive).
// Enough of RFC 6455 to read those, because answering a KeepAlive is how a real Jellyfin proves it is
// still there on an evening when nobody is watching anything. What one read brings is read on its own:
// a frame split across two reads is dropped, and the opcode is not looked at.
fn unmask(buf: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = buf;
    while let [_, second, after @ ..] = rest {
        let len = usize::from(second & 0x7f);
        if len > 125 {
            break; // finstats never sends one this big
        }
        let Some((mask, after)) = after.split_at_checked(if second & 0x80 != 0 { 4 } else { 0 }) else { break };
        let Some((body, next)) = after.split_at_checked(len) else { break };
        let body: Vec<u8> = if mask.is_empty() { body.to_vec() } else { body.iter().zip(mask.iter().cycle()).map(|(b, m)| b ^ m).collect() };
        out.push(String::from_utf8_lossy(&body).into_owned());
        rest = next;
    }
    out
}

pub async fn run() {
    let mock = Arc::new(Mock::new());
    if let Some(after) = env_number::<u64>("SESSIONS_END_MS") {
        let mock = mock.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(after)).await;
            mock.lock().ended = true;
        });
    }
    let listener = http::bind(http::port(8197)).await;
    http::serve(listener, move |req| mock.clone().handle(req)).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn masked(text: &[u8], mask: [u8; 4]) -> Vec<u8> {
        let mut f = vec![0x81, 0x80 | text.len() as u8];
        f.extend_from_slice(&mask);
        f.extend(text.iter().zip(mask.iter().cycle()).map(|(b, m)| b ^ m));
        f
    }

    #[test]
    fn a_masked_frame_reads_back() {
        let text = br#"{"MessageType":"KeepAlive"}"#;
        let f = masked(text, [1, 2, 3, 4]);
        assert_eq!(unmask(&[f.clone(), f.clone()].concat()), vec![String::from_utf8_lossy(text).into_owned(); 2]);
        assert!(unmask(&f[..f.len() - 1]).is_empty(), "half a frame is nothing");
        assert!(unmask(&f[..3]).is_empty(), "half a mask is nothing");
    }

    #[test]
    fn frames_carry_their_length() {
        assert_eq!(&frame("hi")[..2], &[0x81, 2]);
        assert_eq!(&frame(&"x".repeat(300))[..4], &[0x81, 126, 1, 44]);
        assert_eq!(frame(&"x".repeat(70000))[1], 127);
    }

    #[test]
    fn whole_numbers_are_integers() {
        assert_eq!(number(90.0).to_string(), "90");
        assert_eq!(number(12.5).to_string(), "12.5");
    }

    #[test]
    fn camel_case_reaches_every_key() {
        assert_eq!(camel(json!([{"PlayState": {"PositionTicks": 1}}])), json!([{"playState": {"positionTicks": 1}}]));
    }

    #[test]
    fn a_crowd_session_is_json() {
        let crowd = Crowd { size: 1, items: Arc::from([r#""a\"b""#.to_string()]), since: Instant::now() };
        let v: Value = serde_json::from_str(&crowd_session(300, &crowd, 1500)).unwrap();
        assert_eq!(v["NowPlayingItem"]["Id"], "a\"b");
        assert_eq!(v["RemoteEndPoint"], "192.168.1.44");
        assert_eq!(v["PlayState"]["PositionTicks"].as_i64(), Some((300 * 37 % 3000 * 1000 + 1500) * TICKS_PER_MS));
    }
}

fn a_picture() -> Vec<u8> {
    base64::engine::general_purpose::STANDARD.decode(crate::arr::PNG).expect("a valid image")
}

/// A title's theme song's id: its own, backwards (still an id of the same shape, and never the title's).
fn theme_of(id: &str) -> String {
    id.chars().rev().collect()
}

/// A fifth of a second of silence, as a WAV file: 8 kHz, 8-bit, mono.
fn silent_wav() -> Vec<u8> {
    let n: u32 = 1600;
    let mut b = Vec::with_capacity(44 + n as usize);
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(36 + n).to_le_bytes());
    b.extend_from_slice(b"WAVEfmt ");
    b.extend_from_slice(&16u32.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&8000u32.to_le_bytes());
    b.extend_from_slice(&8000u32.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&8u16.to_le_bytes());
    b.extend_from_slice(b"data");
    b.extend_from_slice(&n.to_le_bytes());
    b.extend(std::iter::repeat_n(128u8, n as usize));
    b
}
