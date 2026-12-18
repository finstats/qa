//! qa-check: the QA suite's static rules and small helpers, one subcommand each.
//! Exit 0 = holds (a note, if any, on stdout), 1 = does not (the reason on stdout, as the Python
//! checks printed it), 2 = misuse.
mod acks;
mod answers;
mod coverage;
mod json;
mod privacy;
mod rules;
mod squeeze;
mod zipped;

use std::path::Path;
use std::process::ExitCode;

/// What a check answers: `Ok` with a note (printed when not empty), or `Err` with why it does not hold.
pub type Outcome = Result<String, String>;

const USAGE: &str = "usage: qa-check <command> [args…]
  json <path>…            read JSON on stdin, print each dotted path as Python's print() did
  zip <file>              every member reads back intact; print [[name, size], …]
  squeeze <png>…          rewrite each PNG in place as 256 colours or fewer (the page screenshots)
  covered <root>          every route and every grantable permission is exercised by the suite
  routes <root>           every route in api.rs is in the docs repository's API page
  hosts <root>            the UI loads nothing from other hosts
  own-data-dir <qa dir>   every start of the binary here names a data folder of its own
  privacy <root> [db]     no value from the live database (root's own, or db) in tracked files or commit messages
  third-party <root> [f]  THIRD-PARTY.json is what tools/make-third-party.py writes today
  versions <root>         Cargo.toml, Cargo.lock and the newest changelog entry agree
  tags <root>             every changelog version but the newest has a tag
  workflow <root>         the release workflow's jobs and permissions
  docs-image <root>       docs point at the published image, never a local tag
  css-braces <root>       every stylesheet under web/assets nests its braces
  coverage <root> <llvm-export.json> <ui.json> <baseline.json> <report>   how much of finstats the suite runs, held to the baseline
  acks <file> <db> <user> after a kill -9 in a storm: every acknowledged write still there, or which were lost
  task <id>               stdin /api/tasks: \"<state> <error>\" of that task, none, or unreadable
  backups <names|first|count>   stdin /api/backups
  recap-chapter           stdin /api/recap: the first chapter of the story that has cards
  heatmap-hour            stdin /api/stats/heatmap: the first hour with a play
  status-shape            stdin /api/status before setup: shape only, no server name
  logins-left             stdin the pretend Jellyfin's /qa/logins: sessions never logged out
  requests                stdin the pretend Jellyfin's /qa/requests: \"<all> <session reads>\"
  gaps                    stdin the pretend Jellyfin's /qa/crowd-reads: \"<median> <longest> <reads>\" in seconds
  count                   stdin: how many entries the array has
  record k=v…             one JSON line of the pairs, numbers as numbers
  extend k=v…             stdin's JSON object with the pairs added, as one line
  compact                 stdin's JSON as one line
  load-row                stdin a qa-load http line with cpu_pct and rss_mb: one row of the people table";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let path = Path::new;
    let outcome = match args.as_slice() {
        ["json", paths @ ..] => json::read(paths),
        ["zip", file] => zipped::list(file),
        ["squeeze", files @ ..] => squeeze::run(files),
        ["acks", file, db, user] => acks::judge(file, db, user),
        ["coverage", root, export, ui, baseline, report] => coverage::run(path(root), path(export), path(ui), path(baseline), path(report)),
        ["task", id] => answers::task(id),
        ["backups", what] => answers::backups(what),
        ["recap-chapter"] => answers::recap_chapter(),
        ["requests"] => answers::requests(),
        ["gaps"] => answers::gaps(),
        ["count"] => answers::count(),
        ["record", pairs @ ..] => answers::record(pairs),
        ["extend", pairs @ ..] => answers::extend(pairs),
        ["compact"] => answers::compact(),
        ["load-row"] => answers::load_row(),
        ["heatmap-hour"] => answers::heatmap_hour(),
        ["status-shape"] => answers::status_shape(),
        ["logins-left"] => answers::logins_left(),
        ["covered", root] => rules::covered(path(root)),
        ["routes", root] => rules::routes(path(root)),
        ["hosts", root] => rules::hosts(path(root)),
        ["own-data-dir", qa] => rules::own_data_dir(path(qa)),
        ["privacy", root] => privacy::run(path(root), None),
        ["privacy", root, db] => privacy::run(path(root), Some(path(db))),
        ["third-party", root] => rules::third_party(path(root), None),
        ["third-party", root, judged] => rules::third_party(path(root), Some(path(judged))),
        ["versions", root] => rules::versions(path(root)),
        ["tags", root] => rules::tags(path(root)),
        ["workflow", root] => rules::workflow(path(root)),
        ["docs-image", root] => rules::docs_image(path(root)),
        ["css-braces", root] => rules::css_braces(path(root)),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match outcome {
        Ok(note) => {
            if !note.is_empty() {
                println!("{note}");
            }
            ExitCode::SUCCESS
        }
        Err(why) => {
            println!("{why}");
            ExitCode::FAILURE
        }
    }
}
