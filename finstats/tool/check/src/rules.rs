//! The static rules about the finstats checkout: what checks/{covered,hosts,routes,own-data-dir,
//! third_party}.py and the inline Python in static.sh were. Each is one function answering
//! `Ok(note)` when the rule holds and `Err(reason)` when it does not; `main` prints either.
use crate::Outcome;
use regex::Regex;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn read(path: impl AsRef<Path>) -> Result<String, String> {
    let p = path.as_ref();
    fs::read_to_string(p).map_err(|e| format!("{}: {e}", p.display()))
}

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid pattern")
}

pub fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git").args(args).current_dir(root).output().map_err(|e| format!("git: {e}"))?;
    if !out.status.success() {
        return Err(format!("git {}: {}", args.join(" "), String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Every `.route("…")` in api.rs.
fn routes_of(root: &Path) -> Result<Vec<String>, String> {
    let api = read(root.join("src/api.rs"))?;
    Ok(re(r#"\.route\("([^"]+)""#).captures_iter(&api).map(|c| c[1].to_string()).collect())
}

/// Every route the binary answers is exercised somewhere in this suite, and every permission it
/// hands out is in the grant matrix. A new endpoint that nobody asks for is the one that ships broken,
/// and a new permission nobody tries is the one that opens more than it says.
pub fn covered(root: &Path) -> Outcome {
    let mut suite = String::new();
    for f in ["api.mjs", "browser.mjs", "escalation.mjs", "live.mjs", "mcp.mjs"] {
        suite += &read(root.join("qa/checks").join(f))?;
    }
    let found = routes_of(root)?;
    if found.len() <= 40 {
        return Err(format!("only {} routes found: has api.rs changed shape?", found.len()));
    }
    let routes: BTreeSet<String> = found.into_iter().collect();
    // "/activity/{id}" is asked for as "/api/activity/<some id>": match on the part before the hole.
    let missing: Vec<&String> = routes
        .iter()
        .filter(|r| {
            let path = r.split('{').next().unwrap_or("").trim_end_matches('/');
            // At the root and not under /api: an assistant's address, and where its client looks for a sign-in.
            let stem = if ["/mcp", "/.well-known"].contains(&path) { path.to_string() } else { format!("/api{path}") };
            stem != "/api" && !suite.contains(&stem) // "/api" alone: the "/" route, if one ever appears
        })
        .collect();
    if !missing.is_empty() {
        return Err(format!("no check ever asks for: {}", missing.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")));
    }
    // Every permission an administrator can grant is tried, one at a time, against what it should open.
    let auth = read(root.join("src/auth.rs"))?;
    let grantable = re(r"GRANTABLE: \[&str; \d+\] = \[([^\]]+)\]").captures(&auth).map(|c| c[1].to_string()).ok_or("GRANTABLE has changed shape")?;
    let keys: Vec<&str> = grantable.split(',').map(|k| k.trim().trim_matches('"')).filter(|k| !k.is_empty() && !k.starts_with("SIGN_IN")).collect();
    let untried: Vec<&str> = keys.iter().copied().filter(|k| !suite.contains(&format!("'{k}'"))).collect();
    if !untried.is_empty() {
        return Err(format!("no check grants: {}", untried.join(", ")));
    }
    Ok(format!("{} routes, {} grantable permissions", routes.len(), keys.len()))
}

/// The docs repository, checked out beside finstats as `../docs`, holds the HTTP API page.
const API_PAGE: &str = "../docs/docs/finstats/api.md";

/// The HTTP API page is the contract the UI is written against: every route the server has must be in it.
pub fn routes(root: &Path) -> Outcome {
    let routes: BTreeSet<String> = routes_of(root)?.into_iter().filter(|r| r.starts_with('/')).collect();
    // {id}, ${id}, <id>, :id all mean "a value here".
    let hole_re = re(r"\$?\{[^}]*\}|<[^>]+>|:[a-z_]+\b");
    let hole = |s: &str| hole_re.replace_all(s, "*").into_owned();
    let doc = hole(&read(root.join(API_PAGE))?);
    let missing: Vec<&String> = routes.iter().filter(|r| !doc.contains(&hole(&format!("/api{r}"))) && !doc.contains(&hole(r))).collect();
    if missing.is_empty() {
        Ok(String::new())
    } else {
        Err(format!("not in {API_PAGE}: {}", missing.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")))
    }
}

/// The UI loads nothing from anywhere else: no CDN, no fonts, no analytics. Links out (to a title's
/// page on a metadata site, to the UX patterns) are fine; they are only followed when clicked.
pub fn hosts(root: &Path) -> Outcome {
    const LINKS_OUT: &[&str] = &[
        "w3.org", "uxgoodpatterns.com", "jellyfin.org", "themoviedb.org", "imdb.com", "thetvdb.com", "musicbrainz.org", "tvmaze.com",
        "anidb.net", "anilist.co", "myanimelist.net", "trakt.tv", "theaudiodb.com", "github.com",
        "db-ip.com", // the attribution DB-IP's licence (CC BY 4.0) asks for; the download itself is server-side and opt-in
        "finui.finstats.no", // FinUI's own site (its gallery and FinUI create), linked from Settings → System; never loaded
    ];
    // RFC 2606 keeps .example, and example.com/.net/.org with everything under them, for documentation: a placeholder
    // such as https://jellyfin.example.com can never be loaded from anywhere. Anchored at the start only, as re.match was.
    let local = re(r"^(?:(localhost|127\.|192\.168\.|10\.|jellyfin$|your-server|example$)|[A-Za-z0-9.-]+\.example$|([A-Za-z0-9-]+\.)*example\.(com|net|org)$)");
    let url = re(r"https?://([A-Za-z0-9.-]+)");
    let mut all = vec![root.join("web/index.html"), root.join("web/assets/app.css")];
    // The source, for the line to look at, and what was built of it: FinUI, FinMotion and Preact are in there too.
    for (dir, ext) in [("ui/src", "ts"), ("ui/src", "tsx"), ("web/assets/js", "js")] {
        let of = files(&root.join(dir), ext);
        if of.is_empty() {
            return Err(format!("no .{ext} file under {dir}: has the UI moved, or is it not built?"));
        }
        all.extend(of);
    }
    let mut bad = Vec::new();
    for f in &all {
        for (n, line) in read(f)?.lines().enumerate() {
            for c in url.captures_iter(line) {
                let host = &c[1];
                if local.is_match(host) || LINKS_OUT.iter().any(|l| host.ends_with(l)) {
                    continue;
                }
                bad.push(format!("{}:{}: {host}", f.strip_prefix(root).unwrap_or(f).display(), n + 1));
            }
        }
    }
    if bad.is_empty() { Ok(String::new()) } else { Err(bad.join("\n")) }
}

/// Every file under `dir` with the extension `ext`, in a stable order.
fn files(dir: &Path, ext: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(entries) = fs::read_dir(&d) else { continue };
        for e in entries.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.extension().is_some_and(|x| x == ext) {
                out.push(p);
            }
        }
    }
    out.sort();
    out
}

/// Every start of the finstats binary in this suite names a data folder of its own.
///
/// Without FINSTATS_DATA_DIR the binary opens ./data, and the suite runs from the repository, where
/// ./data is the owner's live database. A stray line in badjellyfin.sh did exactly that on every gate
/// run: it opened the live database with the build under test, which snapshotted it, migrated it and
/// marked it with the new version while the real install was still running on it (found 2026-09-26).
pub fn own_data_dir(qa: &Path) -> Outcome {
    let mut files: Vec<PathBuf> = vec![qa.join("run.sh")];
    if let Ok(entries) = fs::read_dir(qa.join("checks")) {
        files.extend(entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "sh")));
    }
    files.sort();
    let whole = re(r"(?m)^\s*export FINSTATS_DATA_DIR=");
    let looking = re(r#"\[ -x "\$BIN" \]|"\$BIN" --version|^\s*BIN="#);
    let mut bad = Vec::new();
    for f in &files {
        let text = read(f)?;
        if whole.is_match(&text) {
            continue; // the whole script runs on its own folder
        }
        let lines: Vec<&str> = text.lines().collect();
        for (i, line) in lines.iter().enumerate() {
            if !line.contains("\"$BIN\"") || line.trim_start().starts_with('#') || looking.is_match(line) {
                continue; // not a start, or looking at the file rather than running it
            }
            let mut start = i;
            while start > 0 && lines[start - 1].trim_end().ends_with('\\') {
                start -= 1; // a command continued over several lines
            }
            if !lines[start..=i].join("\n").contains("FINSTATS_DATA_DIR=") {
                bad.push(format!("{}:{}: {}", f.strip_prefix(qa).unwrap_or(f).display(), i + 1, line.trim()));
            }
        }
    }
    if bad.is_empty() {
        Ok(String::new())
    } else {
        Err(format!("started without a data folder of its own, so on ./data, the live database:\n  {}", bad.join("\n  ")))
    }
}

/// The CSP is style-src 'self', and a stylesheet whose braces do not balance silently drops every
/// rule after the break.
pub fn css_braces(root: &Path) -> Outcome {
    let assets = root.join("web/assets");
    let mut bad = Vec::new();
    for file in files(&assets, "css") {
        let css = read(&file)?;
        if let Some(why) = unbalanced(&css) {
            bad.push(format!("{}:{why}", file.strip_prefix(&assets).unwrap_or(&file).display()));
        }
    }
    if bad.is_empty() { Ok(String::new()) } else { Err(bad.join("\n")) }
}

/// Where a stylesheet's braces first go wrong: `<line>: closes nothing` (the browser then drops the rule after it, though
/// the counts may come out even), or `<n> left open at the end`. Comments and strings are read as blanks.
fn unbalanced(css: &str) -> Option<String> {
    let blank = |m: &regex::Captures| m[0].chars().map(|c| if c == '\n' { '\n' } else { ' ' }).collect::<String>();
    let css = re(r#"(?s)/\*.*?\*/|"[^"\n]*"|'[^'\n]*'"#).replace_all(css, blank);
    let (mut depth, mut line) = (0i32, 1);
    for ch in css.chars() {
        match ch {
            '\n' => line += 1,
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth < 0 { return Some(format!("{line}: closes nothing")); }
            }
            _ => {}
        }
    }
    (depth > 0).then(|| format!("{depth} left open at the end"))
}

fn first(pattern: &str, text: &str, what: &str) -> Result<String, String> {
    re(pattern).captures(text).map(|c| c[1].to_string()).ok_or_else(|| format!("no version found in {what}"))
}

/// Cargo.toml, Cargo.lock and the newest changelog entry agree.
pub fn versions(root: &Path) -> Outcome {
    let v = first(r#"(?m)^version = "(.+?)""#, &read(root.join("Cargo.toml"))?, "Cargo.toml")?;
    let l = first(r#"name = "finstats"\nversion = "(.+?)""#, &read(root.join("Cargo.lock"))?, "Cargo.lock")?;
    let c = first(r"(?m)^## \[(.+?)\]", &read(root.join("CHANGELOG.md"))?, "CHANGELOG.md")?;
    if v == l && l == c { Ok(String::new()) } else { Err(format!("Cargo.toml {v}, Cargo.lock {l}, CHANGELOG.md {c}")) }
}

/// Every changelog version but the newest (which may be unreleased work in progress) has a tag.
pub fn tags(root: &Path) -> Outcome {
    let changelog = read(root.join("CHANGELOG.md"))?;
    let entries: Vec<String> = re(r"(?m)^## \[(.+?)\]").captures_iter(&changelog).map(|c| c[1].to_string()).collect();
    let tags: BTreeSet<String> = git(root, &["tag"])?.split_whitespace().map(String::from).collect();
    let missing: Vec<&String> = entries.iter().skip(1).filter(|e| !tags.contains(&format!("v{e}"))).collect();
    if missing.is_empty() { Ok(String::new()) } else { Err(format!("no tag for {:?}", missing)) }
}

/// The release workflow is valid YAML with its six jobs in order (the QA suite's allowed to fail), and its permissions are the
/// narrow ones: read by default, write only where a job publishes.
pub fn workflow(root: &Path) -> Outcome {
    use serde_yaml_ng::Value as Y;
    let d: Y = serde_yaml_ng::from_str(&read(root.join(".github/workflows/docker.yml"))?).map_err(|e| format!("not YAML: {e}"))?;
    let jobs = d.get("jobs").and_then(Y::as_mapping).ok_or("no jobs")?;
    let names: Vec<&str> = jobs.keys().filter_map(Y::as_str).collect();
    if names != ["test", "qa", "build", "publish", "release", "prerelease"] {
        return Err(format!("jobs are {names:?}"));
    }
    let s = |v: Option<&Y>| v.and_then(Y::as_str).map(String::from);
    let job = |n: &str| jobs.get(n);
    // The QA suite reports and never holds anything back (the owner's decision, 2026-12-18: a feature lands before its
    // checks do): allowed to fail, needing nothing, needed by nothing, and with no permission beyond the default.
    let qa = job("qa");
    let needed = jobs.values().any(|j| j.get("needs").is_some_and(|n| s(Some(n)).as_deref() == Some("qa") || n.as_sequence().is_some_and(|l| l.iter().any(|x| x.as_str() == Some("qa")))));
    if qa.and_then(|j| j.get("continue-on-error")).and_then(Y::as_bool) != Some(true)
        || qa.is_some_and(|j| j.get("needs").is_some() || j.get("permissions").is_some())
        || needed
    {
        return Err("the qa job is allowed to fail, needs nothing, is needed by nothing and asks for no permission".into());
    }
    if s(job("build").and_then(|j| j.get("needs"))).as_deref() != Some("test")
        || s(job("publish").and_then(|j| j.get("needs"))).as_deref() != Some("build")
        || s(job("release").and_then(|j| j.get("needs"))).as_deref() != Some("publish")
    {
        return Err("the jobs no longer run test → build → publish → release".into());
    }
    let only = |v: Option<&Y>, key: &str, want: &str| -> bool {
        v.and_then(Y::as_mapping).is_some_and(|m| m.len() == 1 && m.get(key).and_then(Y::as_str) == Some(want))
    };
    if !only(d.get("permissions"), "contents", "read") {
        return Err("default permissions must stay read-only".into());
    }
    if !only(job("release").and_then(|j| j.get("permissions")), "contents", "write")
        || s(job("build").and_then(|j| j.get("permissions")).and_then(|p| p.get("packages"))).as_deref() != Some("write")
    {
        return Err("release must have contents: write and nothing else, build packages: write".into());
    }
    // What dev announces is a pre-release, after its image is there, under a tag that cannot set a release off.
    let pre = job("prerelease");
    let says = pre.and_then(|j| j.get("steps")).and_then(Y::as_sequence).map(|st| st.iter().filter_map(|x| s(x.get("run"))).collect::<String>()).unwrap_or_default();
    if s(pre.and_then(|j| j.get("needs"))).as_deref() != Some("publish")
        || s(pre.and_then(|j| j.get("if"))).as_deref() != Some("github.ref == 'refs/heads/dev'")
        || !only(pre.and_then(|j| j.get("permissions")), "contents", "write")
        || says.matches("--prerelease").count() != 2
        || !says.contains("--latest=false")
        || !says.contains("tag=\"$version-dev\"")
    {
        return Err("the pre-release runs after publish, on dev alone, as a pre-release that is never the latest, under X.Y.Z-dev".into());
    }
    // A tag can be moved by whoever holds the action's repository, and every step runs beside the job's token: each
    // action is pinned to a commit.
    let text = read(root.join(".github/workflows/docker.yml"))?;
    let pinned = re(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+@[0-9a-f]{40}$");
    for line in text.lines() {
        if let Some(uses) = line.trim().trim_start_matches("- ").strip_prefix("uses:") {
            let uses = uses.split('#').next().unwrap_or("").trim();
            if !pinned.is_match(uses) {
                return Err(format!("`{uses}` is not pinned to a commit"));
            }
        }
    }
    // The owner's word: no branches from Dependabot. The pins are moved by hand, with a release.
    if root.join(".github/dependabot.yml").exists() {
        return Err(".github/dependabot.yml is back: its branches are not wanted".into());
    }
    // The build cache is one store per repository that every job of a run on main may write; a tag, which publishes
    // :latest, builds without it.
    let steps = job("build").and_then(|j| j.get("steps")).and_then(Y::as_sequence).ok_or("build has no steps")?;
    let push = steps.iter().find(|st| s(st.get("uses")).is_some_and(|u| u.starts_with("docker/build-push-action@"))).ok_or("build has no build-push step")?;
    for key in ["cache-from", "cache-to"] {
        let v = s(push.get("with").and_then(|w| w.get(key))).unwrap_or_default();
        if !v.is_empty() && !v.contains("startsWith(github.ref, 'refs/tags/')") {
            return Err(format!("{key} is used for a tag build too"));
        }
    }
    Ok(String::new())
}

/// Docs point at the image this repository publishes, never at a locally built tag.
pub fn docs_image(root: &Path) -> Outcome {
    let url = git(root, &["remote", "get-url", "origin"])?;
    let repo = re(r"github\.com[:/](.+?)(\.git)?$").captures(url.trim()).map(|c| c[1].to_lowercase()).ok_or("origin is not on GitHub")?;
    let image = format!("ghcr.io/{repo}");
    for f in ["README.md", "docker-compose.yml", "../docs/docs/finstats/install.md", "../docs/docs/finstats/imports/jellystat.md"] {
        let t = read(root.join(f))?;
        if !t.contains(&image) {
            return Err(format!("{f} does not mention {image}"));
        }
        // A bare `finstats:latest`, not the tail of a published image name.
        let local = t.match_indices("finstats:latest").any(|(i, _)| {
            t[..i].chars().next_back().is_none_or(|c| c != '/' && !(c.is_alphanumeric() || c == '_'))
        });
        if local {
            return Err(format!("{f} still uses a local tag"));
        }
    }
    Ok(String::new())
}

/// THIRD-PARTY.json is exactly what tools/make-third-party.py writes today.
///
/// The unit test only asks that every crate in Cargo.lock is listed. A crate dropped from the build
/// but still listed, a licence or repository changed upstream, or a text edited by hand all pass it.
/// This regenerates the notice into a temp file (the suite never writes to the checkout) and asks for
/// the same bytes. That is only fair if the generator is stable, so it runs twice under two different
/// hash seeds first: it once walked a set, and every run reshuffled the texts and which crate's file
/// name a shared text was stored under: an 857-line diff for a re-run that changed nothing.
///
/// The generator is finstats' own and stays Python; this only runs and judges it.
pub fn third_party(root: &Path, judged: Option<&Path>) -> Outcome {
    let tmp = TempDir::new("qa-third-party")?;
    let fresh = generate_notice(root, 1, &tmp.0.join("a.json"))?;
    if generate_notice(root, 2, &tmp.0.join("b.json"))? != fresh {
        return Err("tools/make-third-party.py writes a different file from run to run; walk the packages in a fixed order".into());
    }
    let judged = judged.map_or_else(|| root.join("THIRD-PARTY.json"), Path::to_path_buf);
    let committed = fs::read(&judged).map_err(|e| format!("{}: {e}", judged.display()))?;
    let parse = |b: &[u8]| serde_json::from_slice::<Value>(b).map_err(|e| e.to_string());
    let (want, have) = (parse(&fresh)?, parse(&committed)?);
    if committed == fresh {
        let n = want["components"].as_array().map_or(0, Vec::len);
        return Ok(format!("{n} crates, byte for byte what the generator writes today"));
    }
    let mut problems = notice_differences(&meaning(&want), &meaning(&have));
    problems.truncate(20);
    let detail = if problems.is_empty() { "(same crates and texts; the order or the file names differ)".to_string() } else { problems.join("\n") };
    Err(format!("THIRD-PARTY.json is out of date. Run: python3 tools/make-third-party.py\n{detail}"))
}

/// Runs finstats' generator with the given hash seed, writing to `out` rather than the checkout (and
/// leaving no tools/__pycache__ behind), and answers what it wrote.
fn generate_notice(root: &Path, seed: u32, out: &Path) -> Result<Vec<u8>, String> {
    const RUN: &str = "import importlib.util, sys
spec = importlib.util.spec_from_file_location('make_third_party', sys.argv[1])
gen = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gen)
gen.OUT = sys.argv[2]
gen.main()
";
    let run = Command::new("python3")
        .args(["-c", RUN])
        .arg(root.join("tools/make-third-party.py"))
        .arg(out)
        .current_dir(root)
        .env("PYTHONHASHSEED", seed.to_string())
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .output()
        .map_err(|e| format!("python3: {e}"))?;
    if !run.status.success() {
        return Err(format!("the generator failed: {}", String::from_utf8_lossy(&run.stderr).trim()));
    }
    fs::read(out).map_err(|e| e.to_string())
}

type Notice = BTreeMap<(String, String), (Value, Value, Vec<String>)>;

/// Crate by crate, how the committed notice differs from a fresh one.
fn notice_differences(want: &Notice, have: &Notice) -> Vec<String> {
    let mut problems: Vec<String> = want.keys().filter(|k| !have.contains_key(*k)).map(|(n, v)| format!("missing: {n} {v}")).collect();
    problems.extend(have.keys().filter(|k| !want.contains_key(*k)).map(|(n, v)| format!("no longer a dependency: {n} {v}")));
    for ((name, version), (license, repository, texts)) in want {
        let Some((l, r, t)) = have.get(&(name.clone(), version.clone())) else { continue };
        for (field, differs) in [("license", license != l), ("repository", repository != r), ("texts", texts != t)] {
            if differs {
                problems.push(format!("{name} {version}: {field} differs"));
            }
        }
    }
    problems
}

/// A directory of its own under the system's temp directory, removed when dropped.
struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Result<TempDir, String> {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", std::process::id()));
        fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        Ok(TempDir(dir))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// What a notice says, whatever order it says it in: per crate, its licence, repository and texts.
fn meaning(notice: &Value) -> Notice {
    let texts = notice["notices"].as_array().cloned().unwrap_or_default();
    notice["components"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| {
            let str_of = |v: &Value| v.as_str().map(String::from).unwrap_or_else(|| v.to_string());
            let mut own: Vec<String> = c["notices"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|i| i.as_u64().and_then(|i| texts.get(i as usize)).map(|t| str_of(&t["text"])))
                .collect();
            own.sort();
            ((str_of(&c["name"]), str_of(&c["version"])), (c["license"].clone(), c["repository"].clone(), own))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("qa-check-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("checks")).unwrap();
        d
    }

    #[test]
    fn a_start_without_its_own_data_folder_is_found() {
        let qa = tmp("own");
        fs::write(qa.join("run.sh"), "BIN=x\n[ -x \"$BIN\" ] || exit\nFINSTATS_DATA_DIR=/tmp/a \"$BIN\" relink\n").unwrap();
        fs::write(qa.join("checks/a.sh"), "FINSTATS_DATA_DIR=/tmp/b \\\n  \"$BIN\" serve\n\"$BIN\" relink\n# \"$BIN\" in a comment\n").unwrap();
        fs::write(qa.join("checks/b.sh"), "export FINSTATS_DATA_DIR=/tmp/c\n\"$BIN\" relink\n").unwrap();
        let err = own_data_dir(&qa).unwrap_err();
        assert!(err.contains("checks/a.sh:3: \"$BIN\" relink"), "{err}");
        assert_eq!(err.matches("\n  ").count(), 1, "only the one start: {err}");
        fs::remove_dir_all(qa).unwrap();
    }

    #[test]
    fn a_host_the_pages_would_load_from_is_found_in_the_source_and_in_what_was_built() {
        let root = tmp("hosts");
        for d in ["web/assets/js/chunks", "ui/src/pages"] {
            fs::create_dir_all(root.join(d)).unwrap();
        }
        for (f, text) in [("web/index.html", ""), ("web/assets/app.css", ""), ("ui/src/main.ts", "const to = 'https://jellyfin.example.com';")] {
            fs::write(root.join(f), text).unwrap();
        }
        fs::write(root.join("ui/src/pages/a.tsx"), "// see\nconst a = <img src=\"https://cdn.evil.test/x.png\" />;").unwrap();
        assert!(hosts(&root).unwrap_err().contains("no .js file under web/assets/js"), "a UI that was not built");
        fs::write(root.join("web/assets/js/chunks/b-ABC.js"), "fetch(\"https://stats.evil.test/\");").unwrap();
        assert_eq!(hosts(&root).unwrap_err(), "ui/src/pages/a.tsx:2: cdn.evil.test\nweb/assets/js/chunks/b-ABC.js:1: stats.evil.test");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn braces_inside_comments_do_not_count() {
        let root = tmp("css");
        fs::create_dir_all(root.join("web/assets")).unwrap();
        fs::write(root.join("web/assets/app.css"), "a { b: c } /* { */").unwrap();
        assert!(css_braces(&root).is_ok());
        fs::write(root.join("web/assets/app.css"), "a { b: c ").unwrap();
        assert!(css_braces(&root).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    // A brace that closes nothing ends no rule: the browser drops the rule after it. The counts of a file can still come
    // out even: a stray one after the flame's keyframes in FinUI stopped sparkle twinkling (2026-10-05).
    #[test]
    fn a_stray_brace_in_any_stylesheet_is_found_where_the_counts_come_out_even() {
        let root = tmp("stray");
        fs::create_dir_all(root.join("web/assets/finui/components/x")).unwrap();
        fs::write(root.join("web/assets/app.css"), "a { b: c }").unwrap();
        fs::write(root.join("web/assets/finui/components/x/x.css"), "a { b: c }\n}\n@keyframes k {").unwrap();
        let err = css_braces(&root).unwrap_err();
        assert!(err.contains("finui/components/x/x.css:2"), "{err}");
        fs::write(root.join("web/assets/finui/components/x/x.css"), "a { content: \"}\" }").unwrap();
        assert!(css_braces(&root).is_ok());
        fs::remove_dir_all(root).unwrap();
    }
}
