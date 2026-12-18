//! Plays finstats recorded itself, with the timeline events the playback insights are built from.
//! The imported demo history has no events at all (a tracker keeps a play, not its pauses and
//! seeks), so this adds, on three titles: a drop-off cliff four minutes into a film with a rewind
//! hot spot later in it, subtitles switched on early in another film by several people, and a file
//! nobody ever gets thirty seconds into. Everything is invented; two demo users are left without a live
//! play on purpose, so a history from one tracker alone still exists for the checks that need one.
//!
//! The Python version spread each play's start over half an hour with `hash((user, item, days_ago))`,
//! which Python salts per process; here the same half hour comes from an MD5 of the same three values,
//! so it is the same from one run to the next.

use crate::library::{self, Media, Play, Title};
use crate::{Result, hid, now, open_db};
use rusqlite::{Connection, params};
use std::collections::HashMap;
use std::path::Path;

/// One moment on a play's timeline, `at` seconds after it started.
struct Event {
    at: i64,
    kind: &'static str,
    position: i64,
    from: Option<i64>,
    detail: Option<String>,
}

impl Event {
    fn plain(at: i64, kind: &'static str) -> Event {
        Event { at, kind, position: at, from: None, detail: None }
    }

    /// A jump from one place to another, labelled the way the collector labels one.
    fn seek(at: i64, from: i64, to: i64) -> Event {
        Event { at, kind: "seek", position: to, from: Some(from), detail: Some(format!("{} → {}", clock(from), clock(to))) }
    }

    fn subtitle(at: i64, label: &str) -> Event {
        Event { at, kind: "subtitle", position: at, from: None, detail: Some(label.to_string()) }
    }
}

fn clock(s: i64) -> String {
    if s >= 3600 { format!("{}:{:02}:{:02}", s / 3600, s % 3600 / 60, s % 60) } else { format!("{}:{:02}", s / 60, s % 60) }
}

/// A film nobody would otherwise have.
struct Film {
    name: &'static str,
    year: i64,
    runtime: i64,
    codec: &'static str,
    width: i64,
    height: i64,
    size: i64,
}

/// Where a play was watched from: the app, and the device it ran on.
type On<'a> = (&'a str, &'a str);
const FIREFOX: On = ("Jellyfin Web", "Firefox");

/// Somebody who stopped watching `Northern Static`: who, days ago, where they stopped, and a rewind
/// (from, to) if they made one.
type Stop = (&'static str, i64, i64, Option<(i64, i64)>);

struct Seeder<'a> {
    c: &'a Connection,
    now: i64,
    users: HashMap<String, String>,
}

impl Seeder<'_> {
    /// A play of `title` by `user` that stopped where it was watched to, with its timeline.
    fn play(&self, user: &str, title: &Title, days_ago: i64, watched: i64, (client, device): On, events: &[Event]) -> Result {
        let spread = i64::from_str_radix(&hid(&format!("{user}|{}|{days_ago}", title.id))[..8], 16)? % 1800;
        let started = library::evening(self.now, days_ago) + spread;
        let media = Media { container: Some("mkv"), video_codec: Some("hevc"), width: Some(1920), height: Some(1080), audio_codec: Some("eac3"), audio_language: Some("eng"), ..Media::default() };
        let id = Play { user, started, watched, position: watched, client, device, media, ..Play::default() }.insert(self.c, &self.users, title)?;
        let mut st = self.c.prepare("insert into playback_events(playback_id, at, kind, position_s, from_s, detail) values (?, ?, ?, ?, ?, ?)")?;
        for e in events {
            st.execute(params![id, started + e.at, e.kind, e.position, e.from, e.detail])?;
        }
        Ok(())
    }

    /// Puts `film` in the same library as `beside`.
    fn add(&self, film: &Film, beside: &Title) -> Result<Title> {
        let Film { name, year, runtime, codec, width, height, size } = film;
        let id = crate::sid(&format!("item:{}", name.to_lowercase().replace(' ', "-")));
        self.c.execute(
            "insert into items(id, library_id, type, name, runtime_s, container, video_codec, width, height, size_bytes, path, updated_at, removed)
             values (?, ?, 'Movie', ?, ?, 'mkv', ?, ?, ?, ?, ?, ?, 0)",
            params![id, beside.library_id, name, runtime, codec, width, height, size, format!("/media/movies/{name} ({year})/{name}.mkv"), self.now],
        )?;
        Title::load(self.c, &id)
    }
}

pub fn run(data: &Path) -> Result {
    let mut db = open_db(data)?;
    let tx = db.transaction()?;
    let s = Seeder { c: &tx, now: now(), users: library::users(&tx)? };
    let film = |name: &str| -> Result<(Title, i64)> {
        let title = Title::load(&tx, &library::movie(&tx, name)?)?;
        let runtime = title.runtime_s.ok_or_else(|| format!("{name} has no runtime"))?;
        Ok((title, runtime))
    };

    // ---- 1. "Northern Static": a cliff at four minutes, and a rewind hot spot around 21 minutes in
    let (northern, rt) = film("Northern Static")?;
    // (who, days ago, where they stopped, a rewind: from and to)
    let stops: [Stop; 6] = [("alex", 3, 240, None), ("maria", 4, 250, None), ("jonas", 5, 3600, Some((1440, 1265))),
        ("priya", 6, rt - 20, Some((1420, 1270))), ("alex", 8, rt - 10, Some((1460, 1290))), ("jonas", 9, 1500, Some((1430, 1280)))];
    for (who, days_ago, stop, rewind) in stops {
        let mut events = vec![Event::plain(0, "start")];
        if let Some((from, to)) = rewind {
            events.push(Event::seek(from, from, to));
        }
        if who == "jonas" {
            events.push(Event::seek(1800, 600, 1800)); // a skip ahead: not a rewind
        }
        events.push(Event::plain(stop, "stop"));
        s.play(who, &northern, days_ago, stop, FIREFOX, &events)?;
    }

    // ---- 2. "Paper Moons": subtitles go on a few minutes in, for four people; one only ever turns them off; one late
    let (moons, rt) = film("Paper Moons")?;
    for (who, days_ago, at, label) in [("alex", 2, 150, "eng (subrip)"), ("maria", 3, 200, "eng (subrip)"), ("jonas", 4, 260, "eng (ass)"), ("priya", 5, 290, "eng (subrip)"),
        ("alex", 6, 200, "Off"), ("maria", 7, 1500, "eng (subrip)")]
    {
        let events = [Event::plain(0, "start"), Event::subtitle(at, label), Event::plain(rt - 30, "stop")];
        s.play(who, &moons, days_ago, rt - 30, FIREFOX, &events)?;
    }

    // ---- 3. "Broken Reel": a film in the same library nobody gets thirty seconds into
    let broken = s.add(&Film { name: "Broken Reel", year: 2021, runtime: 5400, codec: "av1", width: 3840, height: 2160, size: 9_876_543_210 }, &northern)?;
    let kodi = ("Kodi", "Living Room");
    for (who, days_ago, watched, on) in [("alex", 1, 8, FIREFOX), ("maria", 2, 12, kodi), ("maria", 3, 5, kodi)] {
        s.play(who, &broken, days_ago, watched, on, &[Event::plain(0, "start"), Event::plain(watched, "stop")])?;
    }
    // ---- 4. "Quiet Reel": a film only two people ever played, so there is a title with no curve to ask about
    let quiet = s.add(&Film { name: "Quiet Reel", year: 2019, runtime: 5100, codec: "h264", width: 1920, height: 1080, size: 4_321_098_765 }, &northern)?;
    for (who, days_ago) in [("alex", 4), ("maria", 7)] {
        s.play(who, &quiet, days_ago, 5000, FIREFOX, &[Event::plain(0, "start"), Event::plain(5000, "stop")])?;
    }
    tx.commit()?;
    println!("playback: 6 live plays with a cliff and 4 rewinds, 6 with subtitle events, 3 tries at a broken file, 2 plays of a quiet one");
    Ok(())
}
