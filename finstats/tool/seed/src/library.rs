//! What the per-instance seeders share: finding people and titles in the seeded library, and planting
//! a play the way the collector would have recorded it. One place for it, so the seeders that plant
//! plays cannot drift apart in how they write one.
use crate::{Result, hid};
use rusqlite::{Connection, params};
use std::collections::HashMap;

pub const DAY: i64 = 86_400;

/// A few minutes past eight in the evening, `days_ago` days before `now`, on UTC days. Any window of a
/// week or more holds the evenings the seeders plant this way.
pub fn evening(now: i64, days_ago: i64) -> i64 {
    now - days_ago * DAY - now.rem_euclid(DAY) + 20 * 3600
}

/// Every person in the library, name → id.
pub fn users(c: &Connection) -> Result<HashMap<String, String>> {
    let mut st = c.prepare("select name, id from users")?;
    let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn movie(c: &Connection, name: &str) -> Result<String> {
    Ok(c.query_row("select id from items where name = ? and type = 'Movie'", [name], |r| r.get(0))?)
}

pub fn episode(c: &Connection, series: &str, season: i64, number: i64) -> Result<String> {
    let sql = "select e.id from items e join items p on p.id = e.series_id where p.name = ? and e.parent_index_number = ? and e.index_number = ?";
    Ok(c.query_row(sql, params![series, season, number], |r| r.get(0))?)
}

/// A title as a play of it names it: what the playbacks row copies from the item.
pub struct Title {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub series_id: Option<String>,
    pub series_name: Option<String>,
    pub season_id: Option<String>,
    pub season_number: Option<i64>,
    pub episode_number: Option<i64>,
    pub library_id: Option<String>,
    pub runtime_s: Option<i64>,
}

impl Title {
    pub fn load(c: &Connection, id: &str) -> Result<Title> {
        let sql = "select id, name, type, series_id, series_name, season_id, parent_index_number, index_number, library_id, runtime_s from items where id = ?";
        Ok(c.query_row(sql, [id], |r| {
            Ok(Title {
                id: r.get(0)?,
                name: r.get(1)?,
                kind: r.get(2)?,
                series_id: r.get(3)?,
                series_name: r.get(4)?,
                season_id: r.get(5)?,
                season_number: r.get(6)?,
                episode_number: r.get(7)?,
                library_id: r.get(8)?,
                runtime_s: r.get(9)?,
            })
        })?)
    }

    /// The runtime, when the library knows one. A runtime of zero is an unknown one, as it is to finstats.
    pub fn runtime(&self) -> Option<i64> {
        self.runtime_s.filter(|&s| s != 0)
    }
}

/// The file a play is of, as far as a seeder says anything about it. Unset is NULL.
#[derive(Default)]
pub struct Media {
    pub container: Option<&'static str>,
    pub bitrate: Option<i64>,
    pub video_codec: Option<&'static str>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub video_range: Option<&'static str>,
    pub bit_depth: Option<i64>,
    pub audio_codec: Option<&'static str>,
    pub audio_channels: Option<i64>,
    pub audio_language: Option<&'static str>,
    pub subtitle_codec: Option<&'static str>,
    pub subtitle_language: Option<&'static str>,
}

/// One play to plant. Every column is always written: the ones a seeder leaves alone are NULL, or 0 for
/// the counters, which are exactly the table's own defaults, so this stores what an insert naming
/// fewer columns would have.
pub struct Play<'a> {
    pub source: &'a str,
    pub source_id: Option<String>,
    pub user: &'a str,
    pub started: i64,
    /// Seconds watched.
    pub watched: i64,
    pub paused: i64,
    pub position: i64,
    pub client: &'a str,
    pub device: &'a str,
    pub app_version: &'a str,
    pub remote_ip: String,
    pub play_method: &'a str,
    pub is_local: bool,
    pub media: Media,
    pub pauses: i64,
    pub seeks: i64,
    pub start_position: Option<i64>,
}

impl Default for Play<'_> {
    /// Somebody at home in a browser, playing the file directly.
    fn default() -> Self {
        Play {
            source: "live",
            source_id: None,
            user: "",
            started: 0,
            watched: 0,
            paused: 0,
            position: 0,
            client: "Jellyfin Web",
            device: "Firefox",
            app_version: "10.11.0",
            remote_ip: "192.168.1.23".into(),
            play_method: "DirectPlay",
            is_local: true,
            media: Media::default(),
            pauses: 0,
            seeks: 0,
            start_position: None,
        }
    }
}

impl Play<'_> {
    /// Writes the play of `title` for the person named `self.user`, and answers its id. It ends once
    /// the time watched and the time paused are over.
    pub fn insert(&self, c: &Connection, users: &HashMap<String, String>, title: &Title) -> Result<i64> {
        let user_id = users.get(self.user).ok_or_else(|| format!("no user named {}", self.user))?;
        let m = &self.media;
        c.execute(
            "insert into playbacks(source, source_id, active, user_id, user_name, item_id, item_name, item_type, series_id, series_name, season_id,
                season_number, episode_number, library_id, started_at, ended_at, duration_s, paused_s, position_s, runtime_s, client, device_name, device_id,
                app_version, remote_ip, play_method, container, bitrate, video_codec, width, height, video_range, bit_depth, audio_codec, audio_channels,
                audio_language, subtitle_codec, subtitle_language, pause_count, seek_count, start_position_s, is_local)
             values (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                self.source, self.source_id, user_id, self.user, title.id, title.name, title.kind, title.series_id, title.series_name, title.season_id,
                title.season_number, title.episode_number, title.library_id, self.started, self.started + self.watched + self.paused, self.watched,
                self.paused, self.position, title.runtime_s, self.client, self.device, hid(&format!("{}{}", self.user, self.device)),
                self.app_version, self.remote_ip, self.play_method, m.container, m.bitrate, m.video_codec, m.width, m.height, m.video_range,
                m.bit_depth, m.audio_codec, m.audio_channels, m.audio_language, m.subtitle_codec, m.subtitle_language,
                self.pauses, self.seeks, self.start_position, self.is_local,
            ],
        )?;
        Ok(c.last_insert_rowid())
    }
}

/// The prefix of the `source_id` a seeder gives a play it imports on purpose. Only the demo history
/// proper is copied to make other plays from (see `geo`), never a play planted to be about something.
pub const PLANTED: &str = "jellystat:seed-";
