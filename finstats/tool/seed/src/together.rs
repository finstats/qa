//! Evenings watched together, in the plain seed: the imported demo history has none, and the Together
//! page has nothing to say without them. Two people on a film, three on an episode, two pairs more:
//! starts a few seconds apart, long overlaps, around eight in the evening on earlier days, so any window
//! of a week or more holds them. Everything is invented; leo is left out so a single-tracker history remains.

use crate::library::{self, PLANTED, Play, Title};
use crate::{Result, now, open_db};
use std::path::Path;

pub fn run(data: &Path) -> Result {
    let mut db = open_db(data)?;
    let tx = db.transaction()?;
    let now = now();
    let users = library::users(&tx)?;

    // The last evening arrived from Jellystat: groups are found across trackers, and sam keeps a history
    // from one tracker alone, which another check needs.
    let evenings = [
        (3, library::movie(&tx, "Glasshouse")?, &["alex", "maria"][..], "live"),
        (5, library::episode(&tx, "Low Orbit", 2, 3)?, &["alex", "maria", "jonas"], "live"),
        (6, library::episode(&tx, "The Rookery", 4, 7)?, &["priya", "jonas"], "live"),
        (9, library::movie(&tx, "Midnight Orchard")?, &["sam", "alex"], "jellystat"),
    ];
    let mut plays = 0;
    for (days_ago, item, people, source) in &evenings {
        let title = Title::load(&tx, item)?;
        let runtime = title.runtime().unwrap_or(5400);
        let start = library::evening(now, *days_ago) + 600; // ten past eight
        for (i, user) in (0i64..).zip(people.iter()) {
            let watched = runtime - 30 - i * 40;
            Play {
                source,
                source_id: (*source == "jellystat").then(|| format!("{PLANTED}together-{days_ago}-{i}")),
                user,
                started: start + i * 7,
                watched,
                position: title.runtime().map_or(watched, |r| r.min(watched)),
                device: ["Living Room TV", "Chrome", "Phone"][i as usize],
                ..Play::default()
            }
            .insert(&tx, &users, &title)?;
            plays += 1;
        }
    }
    tx.commit()?;
    println!("together: {} evenings, {plays} plays", evenings.len());
    Ok(())
}
