//! Builds a completely synthetic finstats demo: a Jellystat-format backup plus generated posters.
//! Nothing here comes from a real server: names, titles and addresses are invented
//! (IPs are from the RFC 5737 documentation ranges).
//!
//! The checks were written against the very file `make_demo.py` wrote, and this writes it byte for
//! byte. That holds only while every draw from the random stream happens in the order the Python
//! drew it (argument by argument, dict value by dict value), so the comments below point out the
//! places where that order is not the obvious one. `qa-seed`'s own snapshot of this file is what
//! says a change kept it.

use crate::draw::{self, Face};
use crate::obj;
use crate::pyjson::{Json, round1};
use crate::pyrandom::Random;
use crate::{Result, hid};
use jiff::{Span, civil::{DateTime, date}};
use std::collections::HashMap;
use std::io::Write;
use std::path::Path;

const MOVIES: &[(&str, i64, &str, i64)] = &[("The Last Cartographer", 2019, "Adventure,Drama", 7560), ("Paper Moons", 2022, "Drama,Romance", 6420), ("Northern Static", 2017, "Science Fiction,Thriller", 7020),
    ("A Quiet Harbour", 2014, "Drama", 6780), ("Glasshouse", 2023, "Thriller,Mystery", 6300), ("Saltwater Kings", 2011, "Crime,Drama", 8100), ("The Long Way Down", 2020, "Comedy", 5760),
    ("Midnight Orchard", 2016, "Fantasy,Adventure", 7380), ("Second Sun", 2024, "Science Fiction", 8040), ("Little Thunder", 2009, "Family,Animation", 5400), ("Copper Hearts", 1998, "Romance,Drama", 6900),
    ("The Understudy", 2021, "Comedy,Drama", 6120), ("Ironwood", 2015, "Western,Action", 7260), ("Low Tide", 2018, "Mystery,Thriller", 6480), ("Birds of August", 1987, "Drama", 7020),
    ("Night Shift Radio", 2022, "Comedy", 5580), ("The Clockmaker's Daughter", 2013, "Fantasy,Family", 6360), ("Red Meridian", 2025, "Action,Thriller", 7740), ("Winterline", 2019, "Drama,Mystery", 6660),
    ("Small Hours", 2023, "Documentary", 5220), ("Parallel Streets", 2010, "Science Fiction,Drama", 7500), ("Honey & Ash", 2016, "Romance", 6000), ("The Ferryman's Coin", 1974, "Crime,Thriller", 6840), ("Open Water Club", 2024, "Comedy,Family", 5640)];
/// (name, year, genres, seasons, episodes per season, runtime)
const SHOWS: &[(&str, i64, &str, i64, i64, i64)] = &[("Harbour Street", 2018, "Crime,Drama", 4, 10, 2640), ("Low Orbit", 2021, "Science Fiction,Drama", 3, 8, 3180), ("The Glass Garden", 2020, "Mystery,Thriller", 2, 8, 3000),
    ("Kitchen Rules Everything", 2019, "Reality,Comedy", 5, 12, 2520), ("Foxglove", 2022, "Fantasy,Adventure", 2, 10, 2880), ("Station Eleven North", 2016, "Drama", 3, 10, 2700),
    ("Tiny Giants", 2023, "Animation,Family", 2, 13, 1380), ("The Rookery", 2015, "Crime,Mystery", 6, 10, 2580), ("Afterparty Club", 2024, "Comedy", 1, 8, 1560), ("Signal & Noise", 2017, "Documentary", 2, 6, 3120)];
const TRACKS: &[(&str, &str)] = &[("Slow Tide", "The Paper Boats"), ("Neon Winter", "Arcade Hearts"), ("Borrowed Light", "June Avery"), ("Homeward", "The Paper Boats"), ("Static Bloom", "Arcade Hearts"), ("Kite Season", "June Avery")];
const USERS: &[(&str, bool)] = &[("alex", true), ("maria", false), ("jonas", false), ("priya", false), ("sam", false), ("leo", false)];
const LIBS: &[(&str, &str)] = &[("Movies", "movies"), ("Shows", "tvshows"), ("Music", "music")];
// A long-running show the way a real library has one: an English original, dubs that stop part way, two dozen subtitle languages.
const ROOKERY_AUDIO: &[&str] = &["eng", "spa", "deu", "fra"];
const ROOKERY_SUBS: &[&str] = &["eng", "spa", "fra", "deu", "ita", "por", "nld", "swe", "nor", "dan", "fin", "pol", "ces", "hun", "ron", "ell", "tur", "heb", "ara", "jpn", "kor", "zho", "tha", "vie"];
const REASONS: &[&str] = &["ContainerNotSupported", "AudioCodecNotSupported", "VideoCodecNotSupported", "SubtitleCodecNotSupported", "ContainerBitrateExceedsLimit", "AudioChannelsNotSupported"];

/// How one person watches.
struct Profile {
    user: &'static str,
    /// How likely they are to watch anything on a given day, before the season and the weekend.
    weight: f64,
    /// (client, device, app version) they watch on.
    clients: &'static [(&'static str, &'static str, &'static str)],
    ip: &'static str,
    /// The hours they start at, a favourite one listed more than once.
    hours: &'static [i8],
    /// How likely a video of theirs is to be transcoded.
    transcode: f64,
    /// How often an evening is a show, a film, music.
    shares: [f64; 3],
}
const PROFILES: &[Profile] = &[
    Profile { user: "alex", weight: 1.0, clients: &[("Jellyfin Web", "Firefox", "10.11.0"), ("Jellyfin Android TV", "Living Room TV", "0.18.4")], ip: "192.168.1.23", hours: &[20, 21, 21, 22, 22, 23, 0], transcode: 0.15, shares: [0.70, 0.22, 0.08] },
    Profile { user: "maria", weight: 0.8, clients: &[("Jellyfin Web", "Chrome", "10.11.0")], ip: "203.0.113.41", hours: &[19, 20, 20, 21, 22], transcode: 0.75, shares: [0.80, 0.20, 0.0] },
    Profile { user: "jonas", weight: 0.55, clients: &[("Infuse-Library", "Apple TV", "8.1.2")], ip: "198.51.100.7", hours: &[21, 22, 23, 23, 0, 1], transcode: 0.05, shares: [0.55, 0.45, 0.0] },
    Profile { user: "priya", weight: 0.45, clients: &[("Jellyfin Android", "Pixel 8", "2.6.2"), ("Finamp", "Pixel 8", "0.9.12")], ip: "203.0.113.98", hours: &[7, 8, 12, 17, 18, 22], transcode: 0.45, shares: [0.45, 0.15, 0.40] },
    Profile { user: "sam", weight: 0.3, clients: &[("Jellyfin iOS", "iPad", "1.6.1")], ip: "192.168.1.57", hours: &[16, 17, 18, 19], transcode: 0.35, shares: [0.85, 0.15, 0.0] },
    Profile { user: "leo", weight: 0.15, clients: &[("Jellyfin Web", "Edge", "10.11.0")], ip: "198.51.100.200", hours: &[13, 14, 20], transcode: 0.85, shares: [0.30, 0.70, 0.0] },
];

// ---------------------------------------------------------------- the files

/// One stream of a file, as Jellyfin's `MediaStreams` lists it.
#[derive(Clone)]
enum Track {
    Video { codec: &'static str, height: i64, range: &'static str },
    Audio { codec: &'static str, channels: i64, language: Option<&'static str>, default: bool, bitrate: i64 },
    Subtitle { language: &'static str },
}

impl Track {
    fn bitrate(&self) -> i64 {
        match self {
            Track::Video { height, .. } => match height { 2160 => 24_000_000, 1080 => 7_000_000, 720 => 3_500_000, _ => 1_500_000 },
            Track::Audio { bitrate, .. } => *bitrate,
            Track::Subtitle { .. } => 0,
        }
    }

    /// Its entry in `MediaStreams`, with the keys in the order the Python dicts had them.
    fn json(&self, index: i64) -> Json {
        match self {
            Track::Video { codec, height, range } => {
                let width = match height { 2160 => 3840, 1080 => 1920, 720 => 1280, _ => 854 };
                obj! { "Type" => "Video", "Codec" => *codec, "Width" => width, "Height" => *height, "VideoRangeType" => *range, "VideoRange" => *range,
                    "BitRate" => self.bitrate(), "BitDepth" => if *codec == "hevc" { 10 } else { 8 }, "Index" => index }
            }
            Track::Audio { codec, channels, language, default, bitrate } => {
                obj! { "Type" => "Audio", "Codec" => *codec, "Channels" => *channels, "Language" => *language, "IsDefault" => *default, "Index" => index, "BitRate" => *bitrate }
            }
            Track::Subtitle { language } => obj! { "Type" => "Subtitle", "Codec" => "subrip", "Language" => *language, "Index" => index },
        }
    }
}

type File = Vec<Track>;

fn streams_json(file: &[Track]) -> Json {
    Json::Arr((0..).zip(file).map(|(i, t)| t.json(i)).collect())
}

fn bitrate(file: &[Track]) -> i64 {
    file.iter().map(Track::bitrate).sum()
}

/// `int(runtime * bitrate / 8)`: an exact product, divided as a float and truncated.
fn size(runtime: i64, file: &[Track]) -> i64 {
    ((runtime * bitrate(file)) as f64 / 8.0) as i64
}

/// A video file with one English audio track and English subtitles.
fn video(height: i64, codec: &'static str, audio: &'static str, channels: i64, range: &'static str) -> File {
    let audio_rate = if channels > 2 { 640_000 } else { 192_000 };
    vec![
        Track::Video { codec, height, range },
        Track::Audio { codec: audio, channels, language: Some("eng"), default: true, bitrate: audio_rate },
        Track::Subtitle { language: "eng" },
    ]
}

/// The same file with one audio track per language: a dub is a second audio track. No randomness, so every other number stays as it was.
fn with_languages(file: &[Track], audio: &[&'static str], subtitles: &[&'static str]) -> File {
    let first_audio = file.iter().find(|t| matches!(t, Track::Audio { .. })).expect("a video file has audio");
    let mut out: File = file.iter().filter(|t| matches!(t, Track::Video { .. })).cloned().collect();
    for (n, lang) in audio.iter().enumerate() {
        let mut dub = first_audio.clone();
        if let Track::Audio { language, default, .. } = &mut dub {
            *language = Some(lang);
            *default = n == 0;
        }
        out.push(dub);
    }
    out.extend(subtitles.iter().map(|&language| Track::Subtitle { language }));
    out
}

fn pick_file(rng: &mut Random) -> File {
    let r = rng.random();
    if r < 0.08 {
        return video(2160, "hevc", "truehd", 8, "HDR10");
    }
    if r < 0.70 {
        let audio = *rng.choice(&["eac3", "ac3", "aac"]);
        let channels = *rng.choice(&[6, 6, 2]);
        return video(1080, "hevc", audio, channels, "SDR");
    }
    if r < 0.92 {
        return video(1080, "h264", "aac", 2, "SDR");
    }
    video(*rng.choice(&[720, 480]), "h264", "aac", 2, "SDR")
}

// ---------------------------------------------------------------- the library

#[derive(PartialEq)]
enum Kind {
    Movie,
    Series,
    Episode,
    Audio,
}

struct Item {
    kind: Kind,
    name: String,
    runtime: i64,
    file: File,
    series: Option<String>,
    season: Option<String>,
}

const STAMP: &str = "%Y-%m-%dT%H:%M:%S.000Z";

fn created(rng: &mut Random) -> String {
    // `timedelta(days=randint(0, 980), hours=randint(0, 23))`: the days are drawn first.
    let days = rng.randint(0, 980);
    let hours = rng.randint(0, 23);
    let base = date(2024, 1, 1).at(0, 0, 0, 0);
    (base + Span::new().days(days) + Span::new().hours(hours)).strftime(STAMP).to_string()
}

fn genres(g: &str) -> Json {
    Json::from(g.split(',').collect::<Vec<_>>())
}

/// The rows of the backup, one list per table, in the order they are written.
#[derive(Default)]
struct Backup {
    libraries: Vec<Json>,
    items: Vec<Json>,
    seasons: Vec<Json>,
    episodes: Vec<Json>,
    users: Vec<Json>,
    plays: Vec<Json>,
    item_info: Vec<Json>,
}

/// Everything but the history: the libraries, what is in them and who watches.
struct Library {
    items: HashMap<String, Item>,
    /// Every show's id, in the order the shows were made; favourites are drawn from this.
    shows: Vec<String>,
    episodes: HashMap<String, Vec<String>>,
    user_ids: HashMap<&'static str, String>,
    server: String,
}

impl Library {
    fn build(rng: &mut Random, backup: &mut Backup) -> Library {
        let server = hid("server");
        let null = Json::Null;
        let library_id: HashMap<&str, String> = LIBS.iter().map(|(n, _)| (*n, hid(&format!("lib{n}")))).collect();
        for (name, collection) in LIBS {
            backup.libraries.push(obj! { "Id" => &library_id[name], "Name" => *name, "ServerId" => &server, "IsFolder" => true, "Type" => "CollectionFolder",
                "CollectionType" => *collection, "ImageTagsPrimary" => hid(&format!("t{name}")), "total_play_time" => "0", "item_count" => "0", "season_count" => "0",
                "episode_count" => "0", "archived" => false });
        }
        let mut items = HashMap::new();

        for (n, (name, year, genre, runtime)) in MOVIES.iter().enumerate() {
            let id = hid(&format!("m{name}"));
            let mut file = pick_file(rng);
            if n % 5 == 0 {
                file = with_languages(&file, &["fra", "eng"], &["eng", "fra", "nor"]); // a dubbed film
            } else if n % 7 == 0 {
                file = with_languages(&file, &["jpn"], &["eng"]); // original audio only, subtitled
            }
            let rating = round1(rng.uniform(5.8, 8.6));
            let added = created(rng);
            backup.items.push(obj! { "Id" => &id, "Name" => *name, "ServerId" => &server, "PremiereDate" => format!("{year}-05-01T00:00:00.000Z"), "EndDate" => null.clone(),
                "CommunityRating" => rating, "RunTimeTicks" => (runtime * 10_000_000).to_string(), "ProductionYear" => *year, "IsFolder" => false, "Type" => "Movie",
                "Status" => null.clone(), "ImageTagsPrimary" => hid(&format!("p{id}")), "ImageTagsBanner" => null.clone(), "ImageTagsLogo" => null.clone(),
                "ImageTagsThumb" => null.clone(), "BackdropImageTags" => null.clone(), "ParentId" => &library_id["Movies"], "PrimaryImageHash" => null.clone(),
                "archived" => false, "DateCreated" => added, "Genres" => genres(genre) });
            backup.item_info.push(obj! { "Id" => &id, "Path" => format!("/media/movies/{name} ({year})/{name} ({year}).mkv"), "Name" => *name,
                "Size" => size(*runtime, &file).to_string(), "Bitrate" => bitrate(&file).to_string(), "MediaStreams" => streams_json(&file), "Type" => "Item" });
            items.insert(id, Item { kind: Kind::Movie, name: name.to_string(), runtime: *runtime, file, series: None, season: None });
        }

        let mut shows = Vec::new();
        let mut episodes = HashMap::new();
        for (name, year, genre, seasons, per_season, runtime) in SHOWS {
            let show = hid(&format!("s{name}"));
            let rating = round1(rng.uniform(6.5, 9.0));
            let added = created(rng);
            backup.items.push(obj! { "Id" => &show, "Name" => *name, "ServerId" => &server, "PremiereDate" => format!("{year}-09-01T00:00:00.000Z"), "EndDate" => null.clone(),
                "CommunityRating" => rating, "RunTimeTicks" => (runtime * 10_000_000).to_string(), "ProductionYear" => *year, "IsFolder" => true, "Type" => "Series",
                "Status" => "Continuing", "ImageTagsPrimary" => hid(&format!("p{show}")), "ImageTagsBanner" => null.clone(), "ImageTagsLogo" => null.clone(),
                "ImageTagsThumb" => null.clone(), "BackdropImageTags" => null.clone(), "ParentId" => &library_id["Shows"], "PrimaryImageHash" => null.clone(),
                "archived" => false, "DateCreated" => added, "Genres" => genres(genre) });
            let base = pick_file(rng);
            let mut file = base.clone();
            let mut ids = Vec::new();
            for s in 1..=*seasons {
                let season = hid(&format!("{show}s{s}"));
                backup.seasons.push(obj! { "Id" => &season, "Name" => format!("Season {s}"), "ServerId" => &server, "IndexNumber" => s, "Type" => "Season",
                    "ParentLogoItemId" => null.clone(), "ParentBackdropItemId" => null.clone(), "ParentBackdropImageTags" => null.clone(), "SeriesName" => *name,
                    "SeriesId" => &show, "SeriesPrimaryImageTag" => hid(&format!("p{show}")), "archived" => false });
                for e in 1..=*per_season {
                    let id = hid(&format!("{show}s{s}e{e}"));
                    let length = runtime + rng.randint(-120, 180);
                    let title = format!("Episode {e}");
                    if *name == "Tiny Giants" {
                        // the dub stops after season one
                        file = with_languages(&base, if s == 1 { &["jpn", "eng"] } else { &["jpn"] }, &["eng", "nor"]);
                    }
                    if *name == "The Rookery" {
                        // a long show with a crowd of languages, several of them partial
                        let dubs = match s { 1 => 4, 2 => 3, 3 | 4 => 2, _ => 1 };
                        let subs = match s { 1 => 24, 2 | 3 => 19, _ => 12 };
                        file = with_languages(&base, &ROOKERY_AUDIO[..dubs], &ROOKERY_SUBS[..subs]);
                    }
                    let added = created(rng);
                    backup.episodes.push(obj! { "Id" => format!("{id}{}", &hid("x")[..8]), "EpisodeId" => &id, "Name" => &title, "ServerId" => &server,
                        "PremiereDate" => null.clone(), "OfficialRating" => "TV-14", "CommunityRating" => null.clone(), "RunTimeTicks" => (length * 10_000_000).to_string(),
                        "ProductionYear" => *year, "IndexNumber" => e, "ParentIndexNumber" => s, "Type" => "Episode", "ParentLogoItemId" => null.clone(),
                        "ParentBackdropItemId" => null.clone(), "ParentBackdropImageTags" => null.clone(), "SeriesId" => &show, "SeasonId" => &season,
                        "SeasonName" => format!("Season {s}"), "SeriesName" => *name, "archived" => false, "DateCreated" => added, "PrimaryImageHash" => null.clone() });
                    backup.item_info.push(obj! { "Id" => &id, "Path" => format!("/media/shows/{name}/Season {s:02}/{name} - S{s:02}E{e:02}.mkv"), "Name" => &title,
                        "Size" => size(length, &file).to_string(), "Bitrate" => bitrate(&file).to_string(), "MediaStreams" => streams_json(&file), "Type" => "Episode" });
                    ids.push(id.clone());
                    items.insert(id, Item { kind: Kind::Episode, name: title, runtime: length, file: file.clone(), series: Some(show.clone()), season: Some(season.clone()) });
                }
            }
            items.insert(show.clone(), Item { kind: Kind::Series, name: name.to_string(), runtime: *runtime, file: Vec::new(), series: None, season: None });
            episodes.insert(show.clone(), ids);
            shows.push(show);
        }

        for (name, artist) in TRACKS {
            let id = hid(&format!("a{name}"));
            let runtime = rng.randint(170, 260);
            let file = vec![Track::Audio { codec: "flac", channels: 2, language: None, default: true, bitrate: 900_000 }];
            let added = created(rng);
            backup.items.push(obj! { "Id" => &id, "Name" => *name, "ServerId" => &server, "PremiereDate" => null.clone(), "EndDate" => null.clone(),
                "CommunityRating" => null.clone(), "RunTimeTicks" => (runtime * 10_000_000).to_string(), "ProductionYear" => 2021, "IsFolder" => false, "Type" => "Audio",
                "Status" => null.clone(), "ImageTagsPrimary" => hid(&format!("p{id}")), "ImageTagsBanner" => null.clone(), "ImageTagsLogo" => null.clone(),
                "ImageTagsThumb" => null.clone(), "BackdropImageTags" => null.clone(), "ParentId" => &library_id["Music"], "PrimaryImageHash" => null.clone(),
                "archived" => false, "DateCreated" => added, "Genres" => vec!["Indie"] });
            backup.item_info.push(obj! { "Id" => &id, "Path" => format!("/media/music/{artist}/{name}.flac"), "Name" => *name, "Size" => (runtime * 112_000).to_string(),
                "Bitrate" => "900000", "MediaStreams" => streams_json(&file), "Type" => "Item" });
            items.insert(id, Item { kind: Kind::Audio, name: name.to_string(), runtime, file, series: None, season: None });
        }

        let user_ids: HashMap<&'static str, String> = USERS.iter().map(|(n, _)| (*n, hid(&format!("u{n}")))).collect();
        for (name, admin) in USERS {
            backup.users.push(obj! { "Id" => &user_ids[name], "Name" => *name, "PrimaryImageTag" => null.clone(), "LastLoginDate" => "2026-09-18T19:00:00.000Z",
                "LastActivityDate" => "2026-09-19T08:00:00.000Z", "IsAdministrator" => *admin });
        }
        Library { items, shows, episodes, user_ids, server }
    }
}

// ---------------------------------------------------------------- the history

enum Evening {
    Show,
    Movie,
    Music,
}

/// A year and three quarters of evenings, day by day, each person by their own habits.
struct History<'a> {
    rng: Random,
    library: &'a Library,
    plays: Vec<Json>,
}

impl History<'_> {
    fn play(&mut self, profile: &Profile, item_id: &str, when: DateTime, fraction: f64) -> DateTime {
        let rng = &mut self.rng;
        let it = &self.library.items[item_id];
        let user = profile.user;
        let audio = it.kind == Kind::Audio;
        // priya's music is always Finamp; nothing is drawn for it.
        let (client, device, app) = if audio && user == "priya" { ("Finamp", "Pixel 8", "0.9.12") } else { *rng.choice(profile.clients) };
        let watched = 20.max((it.runtime as f64 * fraction) as i64);
        let end = when + Span::new().seconds(watched + rng.randint(0, 240));
        let mut transcoding = Json::Null;
        let mut method = "DirectPlay";
        // Audio short-circuits both conditions before any draw.
        if !audio && rng.random() < profile.transcode {
            let video_direct = rng.random() < 0.35;
            let reasons = *rng.choice(&[1, 1, 2]);
            let reasons = rng.sample(REASONS, reasons);
            let bitrate: i64 = *rng.choice(&[4_000_000, 6_000_000, 8_000_000]);
            let hardware = *rng.choice(&["nvenc", "nvenc", "nvenc", "none"]);
            transcoding = obj! { "AudioCodec" => "aac", "VideoCodec" => "h264", "Container" => "ts", "IsVideoDirect" => video_direct, "IsAudioDirect" => false,
                "Bitrate" => bitrate, "Framerate" => 24, "CompletionPercentage" => 50, "Width" => 1920, "Height" => 1080, "AudioChannels" => 2,
                "HardwareAccelerationType" => hardware, "TranscodeReasons" => reasons };
            method = "Transcode";
        } else if !audio && rng.random() < 0.25 {
            method = "DirectStream";
        }
        let episode = it.kind == Kind::Episode;
        let series_name = it.series.as_ref().filter(|_| episode).map(|s| self.library.items[s].name.clone());
        let h = hid(&(self.plays.len() + 1).to_string());
        // `random() < .4 and kind != 'Audio'`: the draw comes first, so audio spends one too.
        let subtitle = if rng.random() < 0.4 && !audio { 2 } else { -1 };
        self.plays.push(obj! {
            "Id" => format!("{}-{}-4{}-a{}-{}", &h[..8], &h[8..12], &h[13..16], &h[17..20], &h[20..32]), "IsPaused" => false, "UserId" => &self.library.user_ids[user],
            "UserName" => user, "Client" => client, "DeviceName" => device, "DeviceId" => hid(&format!("{user}{device}")), "ApplicationVersion" => app,
            "NowPlayingItemId" => if episode { it.series.clone() } else { Some(item_id.to_string()) }, "NowPlayingItemName" => &it.name, "SeasonId" => it.season.clone(),
            "SeriesName" => series_name, "EpisodeId" => episode.then_some(item_id),
            "PlaybackDuration" => watched.to_string(), "ActivityDateInserted" => end.strftime(STAMP).to_string(), "PlayMethod" => method,
            "MediaStreams" => streams_json(&it.file), "TranscodingInfo" => transcoding,
            "PlayState" => obj! { "PositionTicks" => 0, "CanSeek" => true, "IsPaused" => false, "AudioStreamIndex" => if audio { 0 } else { 1 },
                "SubtitleStreamIndex" => subtitle, "PlayMethod" => method },
            "OriginalContainer" => if audio { "flac" } else { "mkv" }, "RemoteEndPoint" => profile.ip, "ServerId" => &self.library.server, "imported" => false,
        });
        end
    }

    /// Every evening from 1 January 2025 to the day the demo was first made.
    fn every_evening(&mut self, favourites: &mut HashMap<&str, Vec<String>>) {
        let library = self.library;
        let mut progress: HashMap<(&str, String), usize> = HashMap::new();
        // The checks count on this day. SEED_TODAY=2026-12-14 writes the history up to another, for the screenshots.
        let today = std::env::var("SEED_TODAY").ok().and_then(|d| d.parse().ok()).unwrap_or(date(2026, 9, 19));
        let mut day = date(2025, 1, 1);
        while day <= today {
            let season = match day.month() { 11 | 12 | 1 | 2 => 1.25, 6 | 7 => 0.8, _ => 1.0 };
            let weekend = day.weekday().to_monday_zero_offset() >= 5;
            for p in PROFILES {
                let rng = &mut self.rng;
                if rng.random() > f64::min(0.95, p.weight * 0.62 * season * if weekend { 1.15 } else { 1.0 }) {
                    continue;
                }
                let hour = *rng.choice(p.hours);
                let minute = rng.randint(0, 59) as i8;
                let mut t = day.at(hour, minute, 0, 0) - Span::new().hours(2); // stored as UTC
                match rng.choices_one(&[Evening::Show, Evening::Movie, Evening::Music], &p.shares) {
                    Evening::Show => {
                        let show = if rng.random() < 0.8 { rng.choice(&favourites[p.user]) } else { rng.choice(&library.shows) }.clone();
                        let length = *rng.choices_one(&[1, 2, 3, 4, 6, 9], &[30.0, 30.0, 18.0, 12.0, 7.0, 3.0]);
                        let length = if weekend { (length as f64 * 1.3) as i64 } else { length };
                        for _ in 0..length {
                            let next = progress.entry((p.user, show.clone())).or_insert(0);
                            let Some(episode) = library.episodes[&show].get(*next) else {
                                // Seen to the end: start it over one day, and pick a new favourite for now.
                                *next = 0;
                                let favs = favourites.get_mut(p.user).expect("everyone has favourites");
                                favs.retain(|s| *s != show);
                                favs.push(self.rng.choice(&library.shows).clone());
                                break;
                            };
                            *next += 1;
                            let fraction = *self.rng.choices_one(&[1.0, 0.97, 0.55, 0.12], &[62.0, 20.0, 10.0, 8.0]);
                            t = self.play(p, episode, t, fraction);
                        }
                    }
                    Evening::Movie => {
                        let movie = hid(&format!("m{}", rng.choice(MOVIES).0));
                        let fraction = *rng.choices_one(&[1.0, 0.95, 0.5, 0.1], &[55.0, 20.0, 15.0, 10.0]);
                        self.play(p, &movie, t, fraction);
                    }
                    Evening::Music => {
                        for _ in 0..rng.randint(3, 9) {
                            let track = hid(&format!("a{}", self.rng.choice(TRACKS).0));
                            t = self.play(p, &track, t, 1.0);
                        }
                    }
                }
            }
            day += Span::new().days(1);
        }
    }
}

// ---------------------------------------------------------------- the file and the pictures

pub fn run(out: &Path) -> Result {
    let mut rng = Random::new(7);
    let mut backup = Backup::default();
    let library = Library::build(&mut rng, &mut backup);
    // `{u: sample(list(episodes), k=randint(3, 6))}`: the size is drawn before the sample, user by user.
    let mut favourites: HashMap<&str, Vec<String>> = HashMap::new();
    for (user, _) in USERS {
        let k = rng.randint(3, 6) as usize;
        favourites.insert(user, rng.sample(&library.shows, k));
    }
    let mut history = History { rng, library: &library, plays: Vec::new() };
    history.every_evening(&mut favourites);
    backup.plays = history.plays;

    write_backup(&out.join("demo-backup.jsonl"), &backup)?;
    println!("plays {} items {}", backup.plays.len(), library.items.len());
    posters(&out.join("data/cache/img"))?;
    println!("posters ok");
    Ok(())
}

fn write_backup(path: &Path, b: &Backup) -> Result {
    let mut f = std::io::BufWriter::new(std::fs::File::create(path)?);
    let tables = [("jf_libraries", &b.libraries), ("jf_library_items", &b.items), ("jf_library_seasons", &b.seasons), ("jf_library_episodes", &b.episodes),
        ("jf_users", &b.users), ("jf_playback_activity", &b.plays), ("jf_item_info", &b.item_info)];
    for (table, rows) in tables {
        writeln!(f, "{}", obj! { "type" => "table", "table" => table }.dumps())?;
        for row in rows {
            writeln!(f, "{}", obj! { "type" => "row", "table" => table, "data" => row.clone() }.dumps())?;
        }
    }
    f.flush()?;
    Ok(())
}

/// A poster for one title, dropped straight into finstats' image cache so no Jellyfin is needed.
struct Poster {
    id: String,
    title: &'static str,
    subtitle: String,
    square: bool,
}

fn posters(cache: &Path) -> Result {
    std::fs::create_dir_all(cache)?;
    let mut all = Vec::new();
    for (name, year, genre, _) in MOVIES {
        let first_genre = genre.split(',').next().unwrap_or_default().to_uppercase();
        all.push(Poster { id: hid(&format!("m{name}")), title: name, subtitle: format!("{year}  ·  {first_genre}"), square: false });
    }
    for (name, year, ..) in SHOWS {
        all.push(Poster { id: hid(&format!("s{name}")), title: name, subtitle: format!("A SERIES  ·  {year}"), square: false });
    }
    for (name, artist) in TRACKS {
        all.push(Poster { id: hid(&format!("a{name}")), title: name, subtitle: artist.to_uppercase(), square: true });
    }
    let fonts = Fonts::load()?;
    draw::in_parallel(&all, |p| p.draw(&fonts, cache))
}

// The posters' fonts travel with the tool (fonts/, SIL Open Font License, LICENSE-Noto.txt beside them): a font found by
// a system path is on one distribution and not another, and GitHub's runner had none of them.
const SERIF_DISPLAY_BLACK: &[u8] = include_bytes!("../fonts/NotoSerifDisplay-Black.ttf");
const SANS_BOLD: &[u8] = include_bytes!("../fonts/NotoSans-Bold.ttf");

struct Fonts {
    title_big: Face,
    title_small: Face,
    subtitle: Face,
}

impl Fonts {
    fn load() -> Result<Fonts> {
        Ok(Fonts {
            title_big: Face::from_bytes("NotoSerifDisplay-Black.ttf", SERIF_DISPLAY_BLACK, 64.0)?,
            title_small: Face::from_bytes("NotoSerifDisplay-Black.ttf", SERIF_DISPLAY_BLACK, 52.0)?,
            subtitle: Face::from_bytes("NotoSans-Bold.ttf", SANS_BOLD, 22.0)?,
        })
    }
}

impl Poster {
    fn draw(&self, fonts: &Fonts, cache: &Path) -> Result {
        let seed = u64::from_str_radix(&hid(self.title)[..6], 16)?;
        let hue = (seed % 360) as f64 / 360.0;
        let (w, h) = if self.square { (600u32, 600u32) } else { (600, 900) };
        let (wf, hf) = (f64::from(w), f64::from(h));
        let top = draw::hls_to_rgb(hue, 0.22, 0.55);
        let bottom = draw::hls_to_rgb((hue + 0.11) % 1.0, 0.52, 0.62);
        let mut img = image::RgbImage::from_fn(w, h, |x, y| {
            let k = (f64::from(y) / hf) * 0.75 + (f64::from(x) / wf) * 0.25;
            let mix = |a: f64, b: f64| (255.0 * (a * (1.0 - k) + b * k)) as u8;
            image::Rgb([mix(top.0, bottom.0), mix(top.1, bottom.1), mix(top.2, bottom.2)])
        });
        for i in 0..5 {
            // a little abstract art so no two posters look alike, each circle from a Random of its own
            let mut r = Random::new(seed + i);
            let cx = r.randint(0, i64::from(w));
            let cy = r.randint((hf * 0.25) as i64, i64::from(h));
            let radius = r.randint(90, 300);
            let tint = (hue + r.uniform(-0.08, 0.18)).rem_euclid(1.0);
            let colour = draw::hls_to_rgb(tint, r.uniform(0.35, 0.7), 0.6);
            draw::ellipse(&mut img, (cx - radius, cy - radius, cx + radius, cy + radius), draw::to8(colour), 70.0);
        }
        draw::rectangle(&mut img, (0, 0, i64::from(w), (hf * 0.42) as i64), [0, 0, 0], 70.0);
        let font = if self.title.chars().count() < 18 { &fonts.title_big } else { &fonts.title_small };
        let mut y = 70.0f32;
        for line in font.wrap(self.title, (w - 90) as f32) {
            font.draw(&mut img, (48.0, y), &line, [255, 255, 255], 245.0);
            y += (font.size * 1.12).trunc();
        }
        fonts.subtitle.draw(&mut img, (50.0, y + 14.0), &self.subtitle, [255, 255, 255], 190.0);
        // Named after the image tag the demo library gives the title, as finstats names a poster it fetched.
        let tag = hid(&format!("p{}", self.id));
        draw::save_sizes(&img, &[64, 96, 160, 300, 480], |size| cache.join(format!("item-{}-primary-{size}-{tag}", self.id)))
    }
}
