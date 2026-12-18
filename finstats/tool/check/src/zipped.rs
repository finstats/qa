//! `qa-check zip <file>`: what `zipfile.ZipFile(f); assert z.testzip() is None` and a listing were in
//! api.mjs. Every member is read through to the end, so a CRC that does not match fails here; the
//! answer is `[[name, size], …]` in the archive's own order, as JSON.
use crate::Outcome;
use std::io::Read;

pub fn list(file: &str) -> Outcome {
    let f = std::fs::File::open(file).map_err(|e| format!("{file}: {e}"))?;
    let mut z = zip::ZipArchive::new(f).map_err(|e| format!("not a ZIP: {e}"))?;
    let mut out = Vec::new();
    for i in 0..z.len() {
        let mut m = z.by_index(i).map_err(|e| e.to_string())?;
        let name = m.name().map_err(|e| format!("member {i} has no readable name: {e}"))?.into_owned();
        let mut sink = Vec::new();
        m.read_to_end(&mut sink).map_err(|e| format!("{name} is damaged: {e}"))?;
        out.push(serde_json::json!([name, m.size()]));
    }
    Ok(serde_json::Value::Array(out).to_string())
}
