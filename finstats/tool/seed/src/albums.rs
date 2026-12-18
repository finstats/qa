//! Albums for the plain seed's music, the way a library read would bring them: the imported demo history knows
//! its tracks but not their albums or artists, so Recently added has no music to show and a library no artists to
//! count. One album per artist (the folder its tracks sit in), named after the artist and added when its newest track
//! was, as a library read would date it, and every track given its album and album artist. Everything is invented.

use crate::{Result, now, open_db};
use std::path::Path;

pub fn run(data: &Path) -> Result {
    let mut db = open_db(data)?;
    let tx = db.transaction()?;
    let now = now();
    let tracks: Vec<(String, String, Option<String>, Option<i64>)> = tx
        .prepare("select id, path, library_id, date_created from items where type = 'Audio' and removed = 0 and path is not null order by path")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut artists: Vec<(String, Option<String>, Option<i64>)> = Vec::new();
    for (id, path, library, added) in &tracks {
        let Some(artist) = Path::new(path).parent().and_then(Path::file_name).and_then(|a| a.to_str()) else { continue };
        let album = format!("{artist}: Collected");
        tx.execute("update items set album = ?1, album_artist = ?2 where id = ?3", (&album, artist, id))?;
        match artists.iter_mut().find(|(a, _, _)| a == artist) {
            Some((_, _, newest)) => *newest = (*newest).max(*added),
            None => artists.push((artist.to_string(), library.clone(), *added)),
        }
    }
    for (artist, library, added) in &artists {
        tx.execute(
            "insert or replace into items(id, library_id, type, name, album, album_artist, production_year, date_created, removed, updated_at)
             values (?1, ?2, 'MusicAlbum', ?3, ?3, ?4, 2021, ?5, 0, ?6)",
            (crate::sid(&format!("album:{artist}")), library, format!("{artist}: Collected"), artist, added, now),
        )?;
    }
    tx.commit()?;
    println!("albums: {} for {} tracks", artists.len(), tracks.len());
    Ok(())
}
