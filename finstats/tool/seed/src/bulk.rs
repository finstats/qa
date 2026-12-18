//! A Jellystat backup of N invented plays over the seed's own users and titles, for the torture stage:
//! large enough that an import, a restore or a snapshot takes long enough to be interrupted halfway.
//!
//!     qa-seed bulk <seed finstats.db> <N> <out.jsonl> [id prefix, default "bulk"]
//!
//! The ids in the file are Jellyfin's own, as a tracker's backup has them: the server finstats keeps in front of an id
//! is taken off on the way out.
//!
//! Deterministic (seeded), so a run that fails can be run again on the same file: the very file the
//! Python `make_bulk.py` wrote, byte for byte, so a cached one from before the Rust is still good.

use crate::obj;
use crate::pyjson::Json;
use crate::pyrandom::Random;
use crate::{Result, hid};
use jiff::{Span, civil::date};
use rusqlite::{Connection, OpenFlags};
use std::collections::HashMap;
use std::io::Write;
use std::path::Path;

pub fn run(db: &Path, n: u64, out: &Path, prefix: &str) -> Result {
    let c = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    let users: Vec<(String, String)> = c.prepare("select substr(id, instr(id, ':') + 1), name from users where removed = 0")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    let movies: Vec<String> = c.prepare("select substr(id, instr(id, ':') + 1) from items where type = 'Movie' and removed = 0")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    let episodes: Vec<(String, String)> = c.prepare("select substr(id, instr(id, ':') + 1), substr(series_id, instr(series_id, ':') + 1) from items where type = 'Episode' and removed = 0 and series_id is not null")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    let runtime: HashMap<String, f64> = c.prepare("select substr(id, instr(id, ':') + 1), coalesce(runtime_s, 1800) from items")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    let mut rng = Random::from_str(&format!("{prefix}-20260926")); // a different prefix is a different history, not the same one renamed
    let start = date(2023, 1, 1).at(0, 0, 0, 0);
    let mut f = std::io::BufWriter::new(std::fs::File::create(out)?);
    writeln!(f, "{}", obj! { "type" => "table", "table" => "jf_playback_activity" }.dumps())?;
    for i in 0..n as i64 {
        let (uid, name) = rng.choice(&users);
        // `random() < .7 and episodes`: the draw is made whether or not there are episodes.
        // (what is playing, the episode when it is one, its name, the show's name, its runtime)
        let (playing, episode, title, show, runtime) = if rng.random() < 0.7 && !episodes.is_empty() {
            let (episode, series) = rng.choice(&episodes);
            (series, Some(episode), "Episode", Some("A Show"), runtime.get(episode).copied().unwrap_or(1800.0))
        } else {
            let movie = rng.choice(&movies);
            (movie, None, "A Film", None, runtime.get(movie).copied().unwrap_or(5400.0))
        };
        let watched = 30.max((runtime * rng.choice(&[1.0, 0.97, 0.6, 0.15])) as i64);
        let end = start + Span::new().seconds(i * 347 + rng.randint(0, 300) + watched);
        let h = hid(&format!("{prefix}{i}"));
        let client = *rng.choice(&["Jellyfin Web", "Jellyfin Android TV", "Infuse-Library"]);
        let device = *rng.choice(&["TV", "Phone", "Laptop"]);
        let method = *rng.choice(&["DirectPlay", "DirectStream", "Transcode"]);
        let data = obj! {
            "Id" => format!("{}-{}-4{}-a{}-{}", &h[..8], &h[8..12], &h[13..16], &h[17..20], &h[20..32]), "IsPaused" => false, "UserId" => uid, "UserName" => name,
            "Client" => client, "DeviceName" => device, "DeviceId" => hid(&format!("{name}dev")), "ApplicationVersion" => "10.11.0",
            "NowPlayingItemId" => playing, "EpisodeId" => episode, "NowPlayingItemName" => title, "SeriesName" => show,
            "SeasonId" => Json::Null, "PlaybackDuration" => watched.to_string(), "ActivityDateInserted" => end.strftime("%Y-%m-%dT%H:%M:%S.000Z").to_string(),
            "PlayMethod" => method, "MediaStreams" => Json::Arr(vec![]), "TranscodingInfo" => Json::Null, "PlayState" => obj! { "PositionTicks" => 0, "IsPaused" => false },
            "OriginalContainer" => "mkv", "RemoteEndPoint" => format!("192.168.1.{}", 10 + i % 50), "ServerId" => "qa", "imported" => false,
        };
        writeln!(f, "{}", obj! { "type" => "row", "data" => data }.dumps())?;
    }
    f.flush()?;
    println!("{n} plays → {}", out.display());
    Ok(())
}
