//! `qa-check coverage`: how much of finstats the whole suite runs, and exactly what it never does.
//!
//! Two sources, made by `checks/coverage.sh`: llvm-cov's JSON export of an instrumented build run through the unit tests
//! and every stage that starts finstats, and what the browser stage ran of the web UI, told by the lines of `ui/src`
//! (`harness/covered.mjs`). The answer is a report of every line that never ran, file by file, and two numbers held to a ratchet in `baseline.json`:
//! they may rise, and the baseline with them, but a change that leaves more of finstats untried than before fails.
use crate::Outcome;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::path::Path;

/// How far a number may fall below its baseline before it is a loss rather than noise: a check that waits on a clock
/// can take one branch or another from run to run.
const SLACK: f64 = 0.15;

/// Lines that never ran, per source file, with every line the test module at the end of the file holds left out
/// (the tests are not what is being measured). `segments` are llvm-cov's: [line, col, count, has_count, is_entry, gap].
/// A line counts as run when any region starting on it ran in any of the binaries.
pub fn rust_lines_not_run(export: &Value, sources: &dyn Fn(&str) -> Option<String>) -> BTreeMap<String, Vec<(u64, String)>> {
    let mut counts: HashMap<String, BTreeMap<u64, u64>> = HashMap::new();
    for f in export["data"][0]["files"].as_array().into_iter().flatten() {
        let Some(name) = f["filename"].as_str().and_then(|n| n.rsplit_once("/src/").map(|(_, rest)| rest.to_string())) else { continue };
        let lines = counts.entry(name).or_default();
        for seg in f["segments"].as_array().into_iter().flatten() {
            let (Some(line), Some(count), Some(true)) = (seg[0].as_u64(), seg[2].as_u64(), seg[3].as_bool()) else { continue };
            let had = lines.entry(line).or_insert(0);
            *had = (*had).max(count);
        }
    }
    let mut out = BTreeMap::new();
    for (name, lines) in counts {
        let Some(text) = sources(&name) else { continue };
        let src: Vec<&str> = text.lines().collect();
        let tests = src.iter().position(|l| l.starts_with("#[cfg(test)]")).map_or(u64::MAX, |i| i as u64 + 1);
        let dead: Vec<(u64, String)> = lines.iter().filter(|(l, c)| **c == 0 && **l < tests).map(|(l, _)| (*l, src.get(*l as usize - 1).unwrap_or(&"").trim_end().to_string())).collect();
        if !dead.is_empty() {
            out.insert(name, dead);
        }
    }
    out
}

/// What was run of the web UI: the characters of code there are and ran, and the lines of each file that never did.
/// `told` is covered.mjs' answer, `{ "ui/src/x.tsx": { size, ran, dead: [line…] } }`; `sources` gives a file's text.
pub fn ui_not_run(told: &Value, sources: &dyn Fn(&str) -> Option<String>) -> Result<(f64, BTreeMap<String, Vec<(usize, String)>>), String> {
    let files = told.as_object().filter(|f| !f.is_empty()).ok_or("nothing is told of the web UI")?;
    let (mut size, mut ran) = (0, 0);
    let mut dead = BTreeMap::new();
    for (file, it) in files {
        let number = |key: &str| it[key].as_u64().ok_or_else(|| format!("{file} has no {key}"));
        let (of, ran_of) = (number("size")?, number("ran")?);
        size += of;
        ran += ran_of;
        if ran_of == 0 {
            dead.insert(file.clone(), vec![(0, "never run by any page".to_string())]);
            continue;
        }
        let text = sources(file).ok_or_else(|| format!("{file} is told of and not there"))?;
        let lines: Vec<&str> = text.lines().collect();
        let never: Vec<(usize, String)> =
            it["dead"].as_array().into_iter().flatten().filter_map(Value::as_u64).map(|n| (n as usize, lines.get(n as usize - 1).unwrap_or(&"").trim_end().to_string())).collect();
        if !never.is_empty() {
            dead.insert(file.clone(), never);
        }
    }
    Ok((if size == 0 { 0.0 } else { 100.0 * ran as f64 / size as f64 }, dead))
}

pub fn run(root: &Path, export: &Path, ui: &Path, baseline: &Path, report: &Path) -> Outcome {
    let export: Value = serde_json::from_str(&std::fs::read_to_string(export).map_err(|e| format!("{}: {e}", export.display()))?).map_err(|e| e.to_string())?;
    let rust_pct = export["data"][0]["totals"]["lines"]["percent"].as_f64().ok_or("the export has no line totals")?;
    let src = root.join("src");
    let dead_rust = rust_lines_not_run(&export, &|name| std::fs::read_to_string(src.join(name)).ok());

    let told: Value = serde_json::from_str(&std::fs::read_to_string(ui).map_err(|e| format!("{}: {e}", ui.display()))?).map_err(|e| e.to_string())?;
    let (js_pct, dead_js) = ui_not_run(&told, &|file| std::fs::read_to_string(root.join(file)).ok())?;

    let mut out = String::new();
    let (n_rust, n_js): (usize, usize) = (dead_rust.values().map(Vec::len).sum(), dead_js.values().map(Vec::len).sum());
    let _ = writeln!(out, "finstats coverage: Rust {rust_pct:.2} % of lines ({n_rust} never run), UI {js_pct:.2} % of its code ({n_js} lines never run)\n");
    for (file, lines) in &dead_rust {
        let _ = writeln!(out, "=== src/{file}: {}", lines.len());
        for (n, l) in lines {
            let _ = writeln!(out, "src/{file}:{n}: {}", l.trim());
        }
    }
    for (module, lines) in &dead_js {
        let _ = writeln!(out, "=== {module}: {}", lines.len());
        for (n, l) in lines {
            let _ = writeln!(out, "{module}:{n}: {}", l.trim());
        }
    }
    std::fs::write(report, &out).map_err(|e| format!("{}: {e}", report.display()))?;

    let base: Value = std::fs::read_to_string(baseline).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let floor = |key: &str| base["coverage"][key].as_f64();
    let mut lost = Vec::new();
    for (key, now) in [("rust_lines", rust_pct), ("ui_code", js_pct)] {
        if let Some(was) = floor(key)
            && now < was - SLACK
        {
            lost.push(format!("{key}: {now:.2} %, below the baseline of {was:.2} %"));
        }
    }
    let summary = format!("Rust {rust_pct:.2} % of lines, UI {js_pct:.2} % of its code; every line never run is in {}", report.display());
    if !lost.is_empty() {
        return Err(format!("less of finstats is run by the suite than before: {}. {summary}", lost.join("; ")));
    }
    let raise: Vec<String> = [("rust_lines", rust_pct), ("ui_code", js_pct)]
        .into_iter()
        .filter(|(k, now)| floor(k).is_none_or(|was| *now > was + 0.5))
        .map(|(k, now)| format!("\"{k}\": {:.2}", (now * 100.0).floor() / 100.0))
        .collect();
    Ok(if raise.is_empty() { summary } else { format!("{summary}\n  raise the baseline in baseline.json to hold it: \"coverage\": {{{}}}", raise.join(", ")) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_ui_is_told_by_its_source_and_a_file_no_page_ran_is_named_once() {
        let told = json!({ "ui/src/a.tsx": { "size": 80, "ran": 60, "dead": [2] }, "ui/src/b.ts": { "size": 20, "ran": 0, "dead": [1, 2] }, "ui/src/c.ts": { "size": 100, "ran": 100, "dead": [] } });
        let (share, dead) = ui_not_run(&told, &|_| Some("const a = 1;\n  never();  \n".into())).unwrap();
        assert_eq!(share, 80.0);
        assert_eq!(dead.keys().collect::<Vec<_>>(), ["ui/src/a.tsx", "ui/src/b.ts"]);
        assert_eq!(dead["ui/src/a.tsx"], vec![(2, "  never();".to_string())]);
        assert_eq!(dead["ui/src/b.ts"], vec![(0, "never run by any page".to_string())]);
        assert!(ui_not_run(&json!({}), &|_| None).is_err(), "nothing told is not everything run");
    }

    #[test]
    fn a_rust_line_ran_when_any_binary_ran_it_and_the_test_module_is_not_measured() {
        let src = "fn a() {}\nfn b() {}\nfn c() {}\n#[cfg(test)]\nmod tests { fn t() {} }\n";
        // The same file twice, as the server and the test binary each see it: line 2 ran in one of them only.
        let export = json!({ "data": [{ "files": [
            { "filename": "/x/finstats/src/f.rs", "segments": [[1, 1, 5, true, true, false], [2, 1, 0, true, true, false], [3, 1, 0, true, true, false], [5, 1, 0, true, true, false]] },
            { "filename": "/x/finstats/src/f.rs", "segments": [[2, 1, 3, true, true, false], [3, 5, 0, false, false, false]] },
        ] }] });
        let dead = rust_lines_not_run(&export, &|n| (n == "f.rs").then(|| src.to_string()));
        assert_eq!(dead["f.rs"].iter().map(|(n, _)| *n).collect::<Vec<_>>(), vec![3], "line 5 is the tests', line 2 ran somewhere");
        assert_eq!(dead["f.rs"][0].1, "fn c() {}");
    }
}
