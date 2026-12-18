//! Invented cast and crew for the demo library, plus generated portraits in the image cache.
//! Reads and writes `<data dir>/finstats.db` and `<data dir>/cache/img`.

use crate::draw;
use crate::pyrandom::Random;
use crate::{Result, hid, open_db};
use std::path::Path;

const FIRST: &[&str] = &["Mara", "Jonas", "Ines", "Tobias", "Priya", "Callum", "Noor", "Elias", "Freya", "Mateo", "Sunniva", "Dario", "Leila", "Anton", "Wren", "Kofi", "Saskia", "Idris", "Halle", "Rune"];
const LAST: &[&str] = &["Lindqvist", "Okafor", "Vance", "Moreau", "Castellano", "Whitlock", "Haddad", "Brandt", "Ashby", "Nakamura", "Solberg", "Ferreira", "Quill", "Adeyemi", "Thorne", "Varga"];

/// The person's id as Jellyfin would give it: in the database it has its server in front, and the picture kept for it
/// is named by this alone.
fn pid(n: &str) -> String {
    hid(&format!("person:{n}"))
}

pub fn run(data: &Path) -> Result {
    let mut rng = Random::new(11);
    let mut db = open_db(data)?;
    let v: i64 = db.query_row("pragma user_version", [], |r| r.get(0))?;
    if v < 8 {
        db.execute_batch(
            "CREATE TABLE item_people (item_id TEXT NOT NULL, person_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, role TEXT,
              sort INTEGER NOT NULL, has_image INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (item_id, person_id, kind)) WITHOUT ROWID;
              CREATE INDEX idx_item_people_person ON item_people(person_id, kind); PRAGMA user_version = 8;",
        )?;
    }
    let tx = db.transaction()?;
    tx.execute("delete from item_people", [])?;
    let mut names: Vec<String> = Vec::new();
    while names.len() < 34 {
        let first = *rng.choice(FIRST);
        let n = format!("{first} {}", rng.choice(LAST));
        if !names.contains(&n) {
            names.push(n);
        }
    }
    let (actors, directors) = names.split_at(26);
    let items: Vec<String> = tx.prepare("select id from items where type in ('Movie','Series') order by name")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    {
        let mut insert = tx.prepare("insert or ignore into item_people (item_id, person_id, kind, name, role, sort, has_image) values (?,?,?,?,?,?,1)")?;
        for iid in &items {
            // A few regulars turn up again and again, so the ranking has a shape.
            let mut cast = rng.sample(&actors[..8], 3);
            cast.extend(rng.sample(&actors[8..], 4));
            rng.shuffle(&mut cast);
            for (s, n) in cast.iter().enumerate() {
                insert.execute(rusqlite::params![iid, format!("1:{}", pid(n)), "Actor", n, None::<String>, s as i64])?;
            }
            let d = if rng.random() < 0.6 { rng.choice(&directors[..3]) } else { rng.choice(directors) };
            insert.execute(rusqlite::params![iid, format!("1:{}", pid(d)), "Director", d, None::<String>, 20])?;
        }
    }
    tx.commit()?;

    let cache = data.join("cache/img");
    std::fs::create_dir_all(&cache)?;
    // Each portrait draws from a Random seeded with the name, never the main stream, so they can be drawn side by side.
    draw::in_parallel(&names, |n| portrait(&cache, n))?;
    let count: i64 = db.query_row("select count(*) from item_people", [], |r| r.get(0))?;
    println!("{} titles ({count},)", items.len());

    // The rest of what a library read writes and an import cannot: one title with a synopsis as long as a
    // real show's and a crowd of studios, which is what makes a hero's text column taller than its poster.
    db.execute(
        "update items set overview = ?, studios = ? where name = 'The Rookery' and type = 'Series'",
        rusqlite::params![
            "A retired detective returns to the coastal town she left twenty years ago, where a string of disappearances \
             leads back to the old lighthouse keeper's family. As the winter storms close the only road out, she has to work \
             alongside the young constable who replaced her, and with a town that would rather keep its secrets than see \
             them solved. Every season opens a new case and closes another door on the one she never finished.",
            r#"["North Pier Pictures","Grey Gull Films","Lantern House","Tidewater Media","Saltmarsh Studio","Harbour Light"]"#
        ],
    )?;
    Ok(())
}

fn portrait(cache: &Path, n: &str) -> Result {
    let (w, h) = (480u32, 720u32);
    let mut r = Random::from_str(n);
    let hue = r.random();
    let top = draw::hsv_to_rgb(hue, 0.35, 0.42);
    let bot = draw::hsv_to_rgb((hue + 0.08) % 1.0, 0.5, 0.12);
    let mut img = image::RgbImage::from_fn(w, h, |_, y| {
        let t = y as f64 / h as f64;
        let mix = |a: f64, b: f64| (255.0 * (a * (1.0 - t) + b * t)) as u8;
        image::Rgb([mix(top.0, bot.0), mix(top.1, bot.1), mix(top.2, bot.2)])
    });
    let (sh, ss, sv) = (0.07 + r.random() * 0.04, 0.25 + r.random() * 0.3, 0.45 + r.random() * 0.4);
    let skin = draw::to8(draw::hsv_to_rgb(sh, ss, sv));
    let cloth = draw::to8(draw::hsv_to_rgb((hue + 0.5) % 1.0, 0.3, 0.2));
    let hair = draw::to8(draw::hsv_to_rgb(0.08, 0.4, 0.08 + r.random() * 0.3));
    draw::ellipse(&mut img, (40, 470, 440, 980), cloth, 255.0); // shoulders
    draw::rounded_rectangle(&mut img, (205, 400, 275, 500), 30.0, skin, 255.0); // neck
    if r.random() < 0.6 {
        draw::ellipse(&mut img, (150, 190, 330, 440), hair, 255.0); // hair behind the head
    }
    draw::ellipse(&mut img, (160, 210, 320, 430), skin, 255.0); // head
    draw::upper_half_ellipse(&mut img, (150, 180, 330, 380), hair, 255.0); // hairline
    let img = image::imageops::blur(&img, 1.2);
    // soft key light: a warm glow that grows across the picture to at most 18%, as Pillow's rotated gradient mask made it
    let img = image::RgbImage::from_fn(w, h, |x, y| {
        let v = (((x as f64 + 0.5) * 256.0 / w as f64 - 0.5).clamp(0.0, 255.0)).round();
        let m = (v * 0.18).trunc() / 255.0;
        let p = img.get_pixel(x, y).0;
        let glow = [255.0, 240.0, 220.0];
        image::Rgb([0, 1, 2].map(|i| (glow[i] * m + p[i] as f64 * (1.0 - m)).round() as u8))
    });
    draw::save_sizes(&img, &[96, 160, 300, 480], |sz| cache.join(format!("item-{}-primary-{sz}", pid(n))))
}
