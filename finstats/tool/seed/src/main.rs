//! qa-seed: the QA suite's generated demo data and the per-instance seeds, in one binary.
//!
//! Each subcommand is the port of one Python generator that used to live in `fixtures/`, and each one
//! produces what that script produced (byte for byte where the output is a file, row for row where it
//! is a database) because the API and browser checks were written against that data.

mod albums;
mod bulk;
mod corrupt;
mod demo;
mod draw;
mod geo;
mod keys;
mod library;
mod mmdb;
mod people;
mod playback;
mod pyjson;
mod pyrandom;
mod showcase;
mod together;

use std::path::{Path, PathBuf};
use std::process::ExitCode;

type Result<T = ()> = std::result::Result<T, Box<dyn std::error::Error>>;

const USAGE: &str = "usage:
  qa-seed demo <seed dir>                                   demo-backup.jsonl and posters in <seed dir>/data/cache/img
  qa-seed people <data dir>                                 invented cast and crew, and their portraits
  qa-seed playback <data dir>                               live plays with timeline events
  qa-seed together <data dir>                               evenings watched together
  qa-seed geo <data dir>                                    places, travel and sign-ins for the Security page
  qa-seed albums <data dir>                                 albums and album artists for the music the demo history knows
  qa-seed keys <data dir>                                   API keys of different kinds, one in each state
  qa-seed showcase <data dir>                               what the README screenshots need
  qa-seed bulk <seed finstats.db> <N> <out.jsonl> [prefix]  a Jellystat backup of N invented plays
  qa-seed corrupt <file>                                    flip 64 bytes in the last quarter of a file
  qa-seed mmdb <out.mmdb> <city|country>                    a geolocation database of invented places, in MaxMind's format";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |i: usize| args.get(i).map(String::as_str);
    let run = match (arg(0), args.len()) {
        (Some("demo"), 2) => demo::run(Path::new(&args[1])),
        (Some("people"), 2) => people::run(Path::new(&args[1])),
        (Some("playback"), 2) => playback::run(Path::new(&args[1])),
        (Some("together"), 2) => together::run(Path::new(&args[1])),
        (Some("geo"), 2) => geo::run(Path::new(&args[1])),
        (Some("albums"), 2) => albums::run(Path::new(&args[1])),
        (Some("keys"), 2) => keys::run(Path::new(&args[1])),
        (Some("showcase"), 2) => showcase::run(Path::new(&args[1])),
        (Some("bulk"), 4 | 5) => match args[2].parse() {
            Ok(n) => bulk::run(Path::new(&args[1]), n, Path::new(&args[3]), arg(4).unwrap_or("bulk")),
            Err(_) => Err(format!("not a number of plays: {}", args[2]).into()),
        },
        (Some("corrupt"), 2) => corrupt::run(Path::new(&args[1])),
        (Some("mmdb"), 3) => mmdb::run(Path::new(&args[1]), &args[2]),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match run {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("qa-seed {}: {e}", args[0]);
            ExitCode::FAILURE
        }
    }
}

/// `hashlib.md5(s.encode()).hexdigest()`, which every generator uses to make ids.
pub fn hid(s: &str) -> String {
    use md5::{Digest, Md5};
    Md5::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// An id as finstats keeps it since 2.5.0: with its server in front. What a seeder writes straight into the database
/// is written this way; what it writes into a file a tracker would have made (`demo`, `bulk`) is the server's own id.
pub fn sid(s: &str) -> String {
    format!("1:{}", hid(s))
}

/// `int(time.time())`. `QA_NOW` pins it, for one purpose only: comparing a seeded database with the one
/// the Python seeders wrote on the same pinned clock.
pub fn now() -> i64 {
    if let Some(n) = std::env::var("QA_NOW").ok().and_then(|s| s.trim().parse::<f64>().ok()) {
        return n as i64;
    }
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// The `qa/` directory: `QA_DIR` when set, else three levels above the binary (`qa/tool/target/release/qa-seed`).
pub fn qa_dir() -> PathBuf {
    if let Some(d) = std::env::var_os("QA_DIR") {
        return PathBuf::from(d);
    }
    let exe = std::env::current_exe().unwrap_or_default();
    exe.ancestors().nth(4).map(Path::to_path_buf).unwrap_or_default()
}

/// The instance's database, which must already exist: opening a missing one would create an empty file.
pub fn open_db(data: &Path) -> Result<rusqlite::Connection> {
    let path = data.join("finstats.db");
    if !path.is_file() {
        return Err(format!("no database at {}", path.display()).into());
    }
    Ok(rusqlite::Connection::open(path)?)
}
