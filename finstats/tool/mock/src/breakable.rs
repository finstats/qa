//! `qa-mock jellyfin-breakable`: a Jellyfin that serves a real (small) library and can be told to
//! misbehave on command, so the integrity guard can be proved from outside: finstats syncs a stocked
//! library, Jellyfin then breaks (an upgrade that empties the response, a wrong shape, garbage types),
//! and finstats must keep the data and halt rather than wipe it. Local QA only; never part of the repository.
//!   /qa/items?mode=normal|empty|garbage|shrink|wrongtypes|shift   what /Items returns from now on (shift: the first
//!                                                           item is deleted after the first page has gone out)
//!   /qa/folders?mode=normal|empty                           what /Library/VirtualFolders returns
//!   /qa/users?mode=normal|empty                             what /Users returns
//!   /qa/userdata?mode=normal|empty                          what a person's played flags read returns (`/Items?Filters=IsPlayed`):
//!                                                           every title asked for, played, or none
//!   /qa/scan?on=1|0                                         Jellyfin's library scan running, or just finished
//!   /qa/state                                               what modes are set, and how many /Items reads happened
//! A mode left out is `normal`; one it does not know is refused (400), so a typo in a stage cannot pass for normal.
//! Environment: PORT (8892), LIB_ITEMS (400), LIB_SHAPE (mixed | tv).
use crate::http::{self, Body, Req, env_number, iso, md5_hex, now_ms};
use hyper::body::Incoming;
use hyper::{Request, Response};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex, MutexGuard};

const LIB: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ADMIN: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

/// What /Items answers.
#[derive(Clone, Copy, PartialEq)]
enum Items {
    Normal,
    /// The classic broken read.
    Empty,
    /// A shape that changed under an upgrade.
    Garbage,
    /// Three items, however many there are.
    Shrink,
    /// The right shape, hostile field types.
    WrongTypes,
    /// The first item deleted while the library is being read: served on the first page, gone from every page after it
    /// (which all move up by one, as Jellyfin's do) and from a read by id.
    Shift,
}

impl Items {
    const ALL: [(&str, Items); 6] = [("normal", Items::Normal), ("empty", Items::Empty), ("garbage", Items::Garbage), ("shrink", Items::Shrink), ("wrongtypes", Items::WrongTypes), ("shift", Items::Shift)];
}

/// What /Library/VirtualFolders and /Users answer: the real list, or none.
#[derive(Clone, Copy, PartialEq)]
enum List {
    Normal,
    Empty,
}

impl List {
    const ALL: [(&str, List); 2] = [("normal", List::Normal), ("empty", List::Empty)];
}

fn name_of<T: PartialEq>(all: &[(&'static str, T)], mode: T) -> &'static str {
    all.iter().find(|(_, m)| *m == mode).map_or("?", |(name, _)| name)
}

struct Modes {
    items: Items,
    folders: List,
    users: List,
    userdata: List,
    item_reads: u64,
    /// The library scan: running, or when the last one ended (ms).
    scanning: bool,
    scan_ended: i64,
}

impl Modes {
    fn json(&self) -> Value {
        json!({"itemsMode": name_of(&Items::ALL, self.items), "foldersMode": name_of(&List::ALL, self.folders),
               "usersMode": name_of(&List::ALL, self.users), "userdataMode": name_of(&List::ALL, self.userdata), "itemReads": self.item_reads, "scanning": self.scanning})
    }
}

struct Mock {
    library: Vec<Value>,
    modes: Mutex<Modes>,
}

// LIB_SHAPE=tv is what a real television library looks like: a handful of shows and thousands of
// episodes. The library read asks for cast and crew of films and shows only, so the two counts are
// wildly different there, which is the shape that catches a read counting the wrong one.
fn type_of(tv: bool, i: usize) -> &'static str {
    match (tv, i) {
        (true, ..=12) => "Series",
        (false, i) if i % 3 == 0 => "Movie",
        _ => "Episode",
    }
}

fn item(tv: bool, i: usize, now: i64) -> Value {
    json!({"Id": md5_hex(&format!("item{i}")), "Name": format!("Title {i}"), "Type": type_of(tv, i), "ParentId": LIB,
        "RunTimeTicks": 36_000_000_000i64, "ProductionYear": 2000 + i % 25, "DateCreated": iso(now - i as i64 * 60_000),
        "MediaSources": [{"Path": format!("/media/x/Title {i}.mkv"), "Size": 1_000_000_000, "Container": "mkv"}],
        "ProviderIds": {"Imdb": format!("tt{}", 1_000_000 + i)}, "Genres": ["Drama"]})
}

impl Mock {
    fn modes(&self) -> MutexGuard<'_, Modes> {
        self.modes.lock().unwrap_or_else(|e| e.into_inner())
    }

    // The library read, in whatever shape the current mode dictates.
    // A real Jellyfin honours IncludeItemTypes, and the cast-and-crew pass depends on it: without
    // that, every read here looks like every other and a read counting the wrong page looks right.
    fn items(&self, r: &Req) -> Value {
        // A person's flags (`Filters=IsPlayed` or `IsFavorite`) are a question of their own, answered from the userdata mode:
        // answered as a library read, the flags read always looked whole.
        if let Some(filter) = r.param("Filters").filter(|f| !f.is_empty()) {
            let types = r.param("IncludeItemTypes").unwrap_or_default();
            let wanted: Vec<&str> = types.split(',').filter(|t| !t.is_empty()).collect();
            let played: Vec<Value> = match (self.modes().userdata, filter.as_str()) {
                (List::Normal, "IsPlayed") => self.library.iter().filter(|it| wanted.is_empty() || it["Type"].as_str().is_some_and(|t| wanted.contains(&t)))
                    .map(|it| { let mut it = it.clone(); it["UserData"] = json!({"Played": true, "PlayCount": 1, "IsFavorite": false}); it }).collect(),
                _ => vec![],
            };
            let start: usize = r.number("StartIndex").unwrap_or(0);
            let limit: usize = r.number("Limit").unwrap_or(500);
            return json!({"Items": played.iter().skip(start).take(limit).collect::<Vec<_>>(), "TotalRecordCount": played.len()});
        }
        let mode = {
            let mut m = self.modes();
            m.item_reads += 1;
            m.items
        };
        let gone = (mode == Items::Shift).then(|| self.library[0]["Id"].clone());
        let types = r.param("IncludeItemTypes").unwrap_or_default();
        let wanted: Vec<&str> = types.split(',').filter(|t| !t.is_empty()).collect();
        let of_type: Vec<&Value> = self.library.iter().filter(|it| wanted.is_empty() || it["Type"].as_str().is_some_and(|t| wanted.contains(&t))).collect();
        let total = of_type.len(); // of the types asked for, which is what Jellyfin reports
        // A start or a limit that is not a whole number is the default one.
        let start: usize = r.number("StartIndex").unwrap_or(0);
        let limit: usize = r.number("Limit").unwrap_or(500);
        let page = || of_type.iter().skip(start).take(limit).map(|&it| it.clone());
        // A read by id (`Ids=a,b`) answers those of them the library as this mode has it still holds, whatever the paging,
        // as Jellyfin does: a shrunk library has lost the rest, an empty or broken one answers as it answers any read.
        if let Some(ids) = r.param("Ids").filter(|s| !s.is_empty()) {
            let asked: Vec<&str> = ids.split(',').collect();
            let holds: Vec<&Value> = match mode {
                Items::Empty | Items::Garbage => vec![],
                Items::Shrink => of_type.iter().take(3).copied().collect(),
                _ => of_type.iter().copied().filter(|it| Some(&it["Id"]) != gone.as_ref()).collect(),
            };
            let found: Vec<Value> = holds.into_iter().filter(|it| it["Id"].as_str().is_some_and(|id| asked.contains(&id))).cloned().collect();
            return match mode {
                Items::Garbage => json!({"Items": "not an array", "TotalRecordCount": "lots"}),
                _ => json!({"Items": found, "TotalRecordCount": found.len()}),
            };
        }
        match mode {
            Items::Normal => json!({"Items": page().collect::<Vec<_>>(), "TotalRecordCount": total}),
            Items::Empty => json!({"Items": [], "TotalRecordCount": 0}),
            Items::Garbage => json!({"Items": "not an array", "TotalRecordCount": "lots"}),
            Items::Shrink => json!({"Items": if start == 0 { &of_type[..total.min(3)] } else { &[] }, "TotalRecordCount": 3}),
            Items::Shift => {
                let left: Vec<&Value> = of_type.iter().copied().filter(|it| start == 0 || Some(&it["Id"]) != gone.as_ref()).collect();
                json!({"Items": left.iter().skip(start).take(limit).map(|&it| it.clone()).collect::<Vec<_>>(), "TotalRecordCount": left.len()})
            }
            Items::WrongTypes => {
                let hostile = page().map(|mut it| {
                    it["RunTimeTicks"] = json!("soon");
                    it["ProductionYear"] = json!({});
                    it["Name"] = json!(12345);
                    it
                });
                json!({"Items": hostile.collect::<Vec<_>>(), "TotalRecordCount": total})
            }
        }
    }

    /// `/qa/<what>?mode=`: sets one mode and says what it is now.
    fn set<T: Copy + PartialEq>(&self, r: &Req, all: &[(&'static str, T)], key: &str, slot: impl FnOnce(&mut Modes) -> &mut T) -> Response<Body> {
        let name = r.given("mode").unwrap_or_else(|| "normal".into());
        let Some(&(name, mode)) = all.iter().find(|(n, _)| *n == name) else {
            return http::json(400, &json!({"error": format!("no such mode: {name}")}));
        };
        *slot(&mut self.modes()) = mode;
        http::json(200, &json!({key: name}))
    }

    async fn handle(self: Arc<Self>, req: Request<Incoming>) -> Response<Body> {
        if http::is_upgrade(&req) {
            return http::respond(404, &[("connection", "close")], ""); // no socket: finstats polls
        }
        let r = Req::read(req).await;
        let body = match r.path() {
            "/qa/items" => return self.set(&r, &Items::ALL, "itemsMode", |m| &mut m.items),
            "/qa/folders" => return self.set(&r, &List::ALL, "foldersMode", |m| &mut m.folders),
            "/qa/users" => return self.set(&r, &List::ALL, "usersMode", |m| &mut m.users),
            "/qa/userdata" => return self.set(&r, &List::ALL, "userdataMode", |m| &mut m.userdata),
            "/qa/state" => self.modes().json(),
            "/qa/scan" => {
                let mut m = self.modes();
                (m.scanning, m.scan_ended) = (r.flag("on"), if r.flag("on") { m.scan_ended } else { now_ms() });
                m.json()
            }
            // Only the library scan, as finstats reads it: running, or idle with when it last ended.
            "/ScheduledTasks" => {
                let m = self.modes();
                json!([{"Id": "task-library", "Key": "RefreshLibrary", "Name": "Scan Media Library", "Category": "Library",
                    "State": if m.scanning { "Running" } else { "Idle" }, "CurrentProgressPercentage": if m.scanning { json!(40.0) } else { Value::Null },
                    "IsHidden": false, "Triggers": [],
                    "LastExecutionResult": {"Status": "Completed", "StartTimeUtc": iso(m.scan_ended - 60_000), "EndTimeUtc": iso(m.scan_ended)}}])
            }
            "/System/Info/Public" | "/System/Info" => json!({"ServerName": "Breakable", "Version": "10.11.0", "Id": "srv", "OperatingSystemDisplayName": "Linux"}),
            "/Users" => match self.modes().users {
                List::Normal => json!([{"Id": ADMIN, "Name": "admin", "Policy": {"IsAdministrator": true, "IsDisabled": false, "EnableRemoteAccess": true, "EnableAllFolders": true, "EnabledFolders": [], "BlockedTags": [], "AllowedTags": [], "BlockUnratedItems": []}}]),
                List::Empty => json!([]),
            },
            "/Library/VirtualFolders" => match self.modes().folders {
                List::Normal => json!([{"ItemId": LIB, "Name": "Films", "CollectionType": "movies", "PrimaryImageItemId": null}]),
                List::Empty => json!([]),
            },
            "/Items" => self.items(&r),
            "/Sessions" | "/Plugins" => json!([]),
            "/Devices" | "/System/ActivityLog/Entries" => json!({"Items": [], "TotalRecordCount": 0}),
            _ => return http::json(404, &json!({})),
        };
        http::json(200, &body)
    }
}

pub async fn run() {
    let port = http::port(8892);
    let n: usize = env_number("LIB_ITEMS").unwrap_or(400);
    let tv = std::env::var("LIB_SHAPE").is_ok_and(|s| s == "tv");
    let now = now_ms();
    let mock = Arc::new(Mock {
        library: (1..=n).map(|i| item(tv, i, now)).collect(),
        modes: Mutex::new(Modes { items: Items::Normal, folders: List::Normal, users: List::Normal, userdata: List::Normal, item_reads: 0, scanning: false, scan_ended: now_ms() - 86_400_000 }),
    });
    let listener = http::bind(port).await;
    println!("breakable Jellyfin on {port} ({n} items)");
    http::serve(listener, move |req| mock.clone().handle(req)).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tv_library_is_a_few_shows_and_many_episodes() {
        let kinds: Vec<&str> = (1..=15).map(|i| type_of(true, i)).collect();
        assert_eq!(kinds.iter().filter(|&&k| k == "Series").count(), 12);
        assert_eq!(type_of(false, 3), "Movie");
        assert_eq!(type_of(false, 4), "Episode");
    }
}
