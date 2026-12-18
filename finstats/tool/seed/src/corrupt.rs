//! Damaged pages deep in a database file, for the torture stage: 64 bytes flipped (`^ 0x5A`) at places
//! drawn from `random.seed(11)` in the last quarter of the file, where the tables are and the header is
//! not. The port of the inline Python in `checks/torture.sh`, flipping exactly the bytes it flipped.

use crate::Result;
use crate::pyrandom::Random;
use std::path::Path;

pub fn run(path: &Path) -> Result {
    let mut b = std::fs::read(path)?;
    let len = b.len() as i64;
    if len < 2 {
        return Err(format!("{} is too small to damage", path.display()).into());
    }
    let mut rng = Random::new(11);
    for _ in 0..64 {
        let at = rng.randrange(len * 3 / 4, len);
        b[at as usize] ^= 0x5A;
    }
    std::fs::write(path, b)?;
    Ok(())
}
