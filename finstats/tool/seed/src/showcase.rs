//! Adds what an imported history cannot have, so the README screenshots show finstats at its best:
//! one play recorded live with a full timeline, and a few evenings of people watching together.
//! Everything is invented, like the rest of the demo data. Times are relative to now, so the shots
//! never look stale.
//!
//! Its draws follow the seeded stream of the Python it replaced, so the screenshots show the same evenings.

use crate::library::{self, Media, Play, Title};
use crate::pyrandom::Random;
use crate::{Result, now, open_db};
use rusqlite::params;
use std::path::Path;

/// An evening watched together: days ago, the title, its season and episode when it is a show, who watched.
type Evening = (i64, &'static str, Option<(i64, i64)>, &'static [&'static str]);

/// Everything about the file of a showcase play: one HEVC file, subtitled, for every one of them.
fn media() -> Media {
    Media { container: Some("mkv"), bitrate: Some(7_600_000), video_codec: Some("hevc"), width: Some(1920), height: Some(1080), video_range: Some("SDR"),
        bit_depth: Some(10), audio_codec: Some("eac3"), audio_channels: Some(6), audio_language: Some("eng"), subtitle_codec: Some("subrip"), subtitle_language: Some("eng") }
}

pub fn run(data: &Path) -> Result {
    let mut rng = Random::new(21);
    let mut db = open_db(data)?;
    let tx = db.transaction()?;
    let now = now();
    let users = library::users(&tx)?;
    let runtime = |t: &Title| t.runtime_s.ok_or_else(|| format!("{} has no runtime", t.name));

    // ---- 1. the play the "timeline" screenshot opens: finished twenty minutes ago, so it tops the Activity list
    let ep = Title::load(&tx, &library::episode(&tx, "Harbour Street", 3, 4)?)?;
    let rt = runtime(&ep)?;
    let t0 = now - 20 * 60 - (38 + 5) * 60 - 28;
    let play = Play { user: "alex", started: t0, watched: 38 * 60 + 8, paused: 5 * 60 + 20, pauses: 2, seeks: 1, start_position: Some(312), position: rt - 45, media: media(), ..Play::default() };
    let pid = play.insert(&tx, &users, &ep)?;
    let at = |m: i64, s: i64| t0 + m * 60 + s;
    let events = [(at(0, 0), "start", 312, None), (at(10, 10), "pause", 922, None), (at(13, 10), "resume", 922, None),
        (at(18, 25), "subtitle", 1237, Some("eng (subrip)")), (at(25, 0), "seek", 1990, Some("27:12 → 33:10")),
        (at(31, 30), "pause", 2380, None), (at(34, 10), "resume", 2380, None), (at(43, 28), "stop", rt - 45, None)];
    for (t, kind, pos, detail) in &events {
        tx.execute("insert into playback_events(playback_id, at, kind, position_s, detail) values (?, ?, ?, ?, ?)", params![pid, t, kind, pos, detail])?;
    }

    // ---- 2. watching together: the same title, started within a minute of each other, for a long overlap
    let evenings: [Evening; 8] = [(2, "Glasshouse", None, &["alex", "maria"]), (5, "Low Orbit", Some((2, 3)), &["alex", "maria", "jonas"]),
        (6, "Low Orbit", Some((2, 4)), &["alex", "maria", "jonas"]), (9, "The Rookery", Some((4, 7)), &["priya", "leo"]), (12, "Second Sun", None, &["alex", "maria"]),
        (16, "The Rookery", Some((4, 8)), &["priya", "leo"]), (19, "Low Orbit", Some((2, 5)), &["alex", "jonas"]), (23, "Midnight Orchard", None, &["maria", "sam", "alex"])];
    for (days_ago, name, episode, people) in &evenings {
        let id = match episode {
            Some((s, e)) => library::episode(&tx, name, *s, *e)?,
            None => library::movie(&tx, name)?,
        };
        let title = Title::load(&tx, &id)?;
        let rt = runtime(&title)?;
        let start = library::evening(now, *days_ago) + rng.randint(0, 2400); // around eight in the evening
        for (n, user) in (0i64..).zip(people.iter()) {
            let remote = n > 0 && ["Low Orbit", "Midnight Orchard"].contains(name); // somebody joins from elsewhere
            let first = n == 0;
            // Drawn in the order the Python evaluated its keyword arguments: the start before the length.
            let started = start + n * rng.randint(4, 35);
            let watched = (rt as f64 * rng.uniform(0.93, 1.0)) as i64 - n * 20;
            Play {
                user,
                started,
                watched,
                position: rt.min(watched),
                remote_ip: if remote { "203.0.113.41".into() } else { format!("192.168.1.{}", 23 + n) },
                is_local: !remote,
                client: if first { "Jellyfin Android TV" } else { "Jellyfin Web" },
                app_version: if first { "0.18.4" } else { "10.11.0" },
                device: if first { "Living Room TV" } else { "Chrome" },
                play_method: if remote { "Transcode" } else { "DirectPlay" },
                media: media(),
                ..Play::default()
            }
            .insert(&tx, &users, &title)?;
        }
    }
    // ---- 3. a real install has read its library; an import alone leaves the status bar saying "not synced yet"
    tx.execute("update items set updated_at = ? where updated_at is null or updated_at = 0", [now - 40 * 60])?;
    tx.commit()?;
    println!("showcase: 1 play with {} timeline events, {} evenings of group watching", events.len(), evenings.len());
    Ok(())
}
