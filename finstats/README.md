# FinStats QA

One command that answers "is this safe to release?" for [FinStats](https://github.com/finstats/finstats).
The suite is the `finstats/` folder of the QA repository, linked into a FinStats checkout as `qa/` (FinStats ignores
`/qa`), so `qa/run.sh` runs from the FinStats folder. See the repository's top README for the setup:

```sh
git clone https://github.com/finstats/finstats.git
git clone https://github.com/finstats/qa.git
qa/link.sh                                   # finstats/qa -> ../qa/finstats
cd finstats/ui && npm ci && npm run build && cd ..
npm --prefix qa install
qa/run.sh
```

**FinStats is written test-first, and this is where half of that happens.** Red–Green–Refactor: no
production code before a failing test asks for it. Pure logic gets a `#[cfg(test)]` module next to
the code over there; anything only observable from outside (an endpoint, an auth boundary, the
collector on a real socket, wrong data from Jellyfin, a page in a browser) gets its failing check
**here, first**, and only then the fix. So this is not a net under finished work; it is the Red half
of the cycle for everything the unit tests cannot reach. See `AGENTS.md` for the habits that go with
it, including proving a new check actually fails against the bug it is about.

## Nothing real goes in here

This repository is public, so it holds the same promise FinStats does: **every value in it is
invented.** Names, titles, addresses, keys and device names come from the generators in `tool/seed`
and the pretend servers in `tool/mock`, never from a real Jellyfin, a real export or a real network.
A bug seen on a real server becomes a fixture with the same *shape*, written by hand. Addresses are
from the documentation ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`) or an ordinary
home range such as `192.168.1.0/24`; people are `alex`, `maria`, `sam` and friends.

The static stage holds that: when a FinStats checkout has a live database in `data/`, `qa-check
privacy` reads it read-only and fails if any of its values (server name, Jellyfin address, user
names, public addresses, device names, keys) appears in a tracked file or commit message, of FinStats
*and* of this suite.

Run logs and measurements go to `logs/`, which is not committed: they describe the machine they ran
on. `node_modules/`, `.cache/` and `tool/target/` are not committed either, for size, and are all
rebuilt on demand: `npm install`, then a first `qa/run.sh` (or `--fresh`); run.sh builds the Rust
tools in `tool/` itself.

## Running it

```sh
qa/run.sh              # the everyday gate: everything but torture and soak (~70 s, 650+ checks)
qa/run.sh static       # build, unit tests, lint budget, the UI's types, repo and privacy hygiene
qa/run.sh upgrade      # an update from the release that is published: nothing lost, killed half way, a full disk, and the way back
qa/run.sh badjellyfin  # wrong data from Jellyfin: keep the data, halt cleanly, recover, never a silent wipe
qa/run.sh socket       # the live transport, against a pretend Jellyfin that misbehaves on purpose
qa/run.sh api          # every endpoint: shape, numbers, permissions, hostile input, backups, speed
qa/run.sh escalation   # somebody who is not an administrator trying to become one (api runs it too, beside it)
qa/run.sh mcp          # an AI assistant's way in: the protocol in each version, who is let in, and every tool held to the API
qa/run.sh endurance    # torture, then soak (~10 min): not in the everyday gate; before a release and after database work
qa/run.sh coverage     # how much of finstats the suite runs, every line it never does (~10 min, alone; totals held to baseline.json)
qa/run.sh cli          # the command line: version, help, a mistyped command, backup, restore, imports, relink
qa/run.sh torture      # the database: kill -9 mid-write, a full disk, damaged files, 120,000 plays (~4 min)
qa/run.sh soak         # CPU, memory, threads, open files over minutes, and the web app left open (~6 min)
qa/run.sh browser      # every page in a real browser at desktop and phone width, plus the main journeys
qa/run.sh i18n         # the languages: choosing one, plurals, placeholders, the patch notes in each
qa/run.sh pure         # the web UI's rules that are nothing but rules: the now playing clock, the charts' way between ranges
qa/run.sh finui        # FinUI's repository (../finui): its checks and tests, finstats is built with its commit, its gallery and FinUI create
qa/run.sh finmotion    # FinMotion's repository (../finmotion): its QA (finmotion/qa, a repository of its own), finstats wears its files
qa/run.sh docker       # the image as strangers run it (fresh root-owned data folder, PUID/PGID, --user)
qa/run.sh screenshots  # retake ../docs/docs/assets/screenshots/*.png from the demo data; look at them, then commit them yourself
qa/run.sh serve        # a throwaway instance to look at by hand (Ctrl+C removes it)
qa/run.sh --fresh api  # regenerate the demo data first
```

Exit code 0 means every check passed. Nothing here touches `./data` or the running container: each
run copies generated, invented data (`qa-seed`) into a temp dir, starts finstats on :8191 against a
pretend Jellyfin on :8192 (`qa-mock`), and deletes it all afterwards.

## Why it is quick

A gate nobody wants to wait for is a gate that gets skipped, so three rules hold here:

* **Wait for the thing, not for a duration.** `socket.sh` polls ten times a second for the state it
  expects (`awaits`, `await_log`, `await_plays`); a sleep is only ever for *measuring a window*,
  where the point is that nothing happened. Those are as short as still catches the bug they are
  about, and they are what the wall time is made of.
* **Run what shares nothing at the same time.** The live-transport scenarios each have their own
  ports and their own temp directory, so they run eight at a time (`QA_JOBS`) and print in a fixed
  order when they are done. Auditing a page writes nothing either, so the browser sweeps run five
  contexts at a time (`QA_BROWSER_WORKERS`). And the live transport and the image build run alongside
  the other stages: the suite costs its slowest stage, not the sum of them.
* **A minute-long proof belongs in Rust, not on the wire.** The read storm needed a play longer than
  `PAUSED_SAFETY_SILENCE` and then a minute of paused silence: two real minutes of watching a real
  server. It is now `three_minutes_of_playing_then_a_pause_is_almost_no_reads_at_all` in
  `collector.rs`: seven simulated minutes through the very objects the loop uses, gate included, in
  microseconds. (Reintroduce the bug and it fails with a read a second; that is how it was checked.)
  What stayed here is what only the shipped binary can show: that it is wired to those, on a real
  socket. Whenever a check is slow because it is waiting out one of the collector's own clocks, this
  is the move.
* **Know where the time goes before changing anything.** `QA_TIME=1` prints the cost of each section.

What is left is real: a browser opening every page twice over, and an image built and run. The
`Dockerfile` keeps its cargo cache between builds (two BuildKit mounts), which took a rebuild after a
source change from about 220 s to 95. `QA_ONLY=pause_is_not` runs a single live-transport scenario
while working on it.

**Measure before deciding what is slow.** Asked in September 2026 whether some of this could move
into Rust to speed it up, the timings said no and pointed somewhere else entirely:

| stage | on its own | |
|---|---|---|
| browser | 148 s | a real Chromium opening every page twice, plus the journeys |
| api | 41 s | 191 checks over HTTP, 21 s of which is deliberately measuring response times |
| bad data from Jellyfin | 30 s | starting and halting finstats over and over |
| live transport | 25 s | 138 s of deliberate silence, but eight scenarios at a time |
| static | 7 s | build, unit tests, clippy, the hygiene checks |
| image | 8 s | on a warm cache |
| first run | 1 s | |

So the 138 seconds of waiting in the live transport cost 25 s of wall time and none of the critical
path, and the proof that *could* move to Rust already had: the read storm is a unit test, and so are
`trustworthy_removal` and `refuse_downgrade`. What was left was 61 s of guessed `wait(ms)` calls in
`browser.mjs` (the one stage the "wait for the thing" rule had never been applied to) and a stage
order that forked the long jobs *after* the short ones instead of before.

Before: 11 minutes, one stage and one scenario at a time, 469 seconds of it asleep on purpose.
Then: 224 s.

**Measured again on 2026-09-29**, the same machine, the old suite (a40a6d9) and the new one each run
whole, back to back, on the same cached seed:

| stage | before | after | what changed |
|---|---|---|---|
| browser | 223 s | 65 s | four parts, each on an instance of its own |
| api | ~50 s | 50 s | nothing (it is now the other long pole) |
| privilege escalation | ~46 s, *after* api | 50 s, *beside* api | an instance of its own |
| static | ~13 s, before api | 6 s, beside it | the Python rules are Rust; `privacy` 8.7 s → 0.08 s |
| bad data from Jellyfin | before api | 25 s, beside it | |
| live transport, image, first run | beside | beside | the mocks start in 7 ms, not 58 |
| **the whole gate** | **223.6 s** | **71.5 s** | 653 checks either way |

Rust made the static stage and the demo data (16.9 s → 0.5 s, on `--fresh`) quicker; the gate itself
got quicker because nothing waits for anything it does not need any more. What is left is api and
escalation at about 50 s each and the browser's parts at about a minute: the next saving is in them,
not in the language.

## What is checked

**static**: release build; unit tests; clippy stays within its warning budget (`baseline.json`; lower it
when you clean some up, never raise it casually); the web UI's types hold (`tsc`: every name imported and used is
there, every prop is one its component takes), and so do those of the checks' own entry; every entry of it guards its
addresses before anything else; nothing a build makes is committed; no inline styles (CSP; that no page makes markup
of a text is one of finstats' unit tests, `web.rs`); the UI loads nothing from other hosts; version, lock file, changelog and tags agree; every route is in
the docs repository's `docs/finstats/api.md`; nothing private is or ever was committed; no LLM attribution; one commit identity;
conventional subjects; **no value from the live database (names, addresses, the API key) appears in any
tracked file or commit message**, of FinStats or of this suite.

**socket**: the live transport, each scenario its own pretend Jellyfin that can misbehave on purpose:
a subscription answered with nothing (trusted, not written off), an idle server (not one request in
16 s), a play (polled every second, pushes stopped), everything paused (handed to the socket, nothing
asked), a pause after a minute of watching (no burst, one safety read a minute), a transcode that
settles back to direct play (said once), a camelCase server, a server with no `/socket`, one that dies
mid-play and one that accepts and says nothing. Every claim on `/api/status` is checked against what
the pretend Jellyfin actually saw on the wire, and against the log.

**upgrade**: what somebody goes through when they pull the next image. The data is made by the published release's own binary (taken out of
its image, kept in `.cache/releases`), then opened by this build: every row of what a person has is compared, the totals on the pages too; the
update is killed at 48 moments, meets a full disk and a Jellyfin that is away or says it is empty, and happens in the middle of two plays; the
old version refuses the new data and works on the copy made before. A browser looks on while it runs: the update's own screen, and that the app opens by itself. Then the jump from 2.0.0 and up. `QA_UPGRADE_DB=<file>` does the same on a
copy of a real database, with no network at all.

**badjellyfin**: wrong data from Jellyfin must never bork the install. A stocked library syncs; Jellyfin then breaks the
way a breaking upgrade would (an empty `/Items`, a changed response shape, hostile field types, an empty library list) and
finstats must keep what it holds, stop cleanly with a reason (exit 70) rather than marking everything removed, come back up
once Jellyfin is itself again, and let a genuine emptying through with `FINSTATS_ALLOW_LIBRARY_SHRINK=1`. Its own breakable
mock (`qa-mock jellyfin-breakable`), driven through `/qa/*` mode switches.

**api**: includes an exhaustive **auth-boundary sweep**: a table of every route is checked against the ones actually
wired in `src/api.rs` (a new or removed route that nobody classifies fails the suite), then every endpoint is called three
ways: no session (public ones answer, every other is 401), a signed-in user with no permissions (admitted to user
endpoints, refused at every gated one), and an administrator (admitted everywhere, never 401/403). So an auth extractor
dropped from a handler turns that endpoint into a 200-without-a-session and fails immediately. Beyond that: every GET the UI makes returns the keys the UI reads; totals agree with the database and with
each other; paging has no repeats; sorting is correct both ways and only accepts known columns; search
finds reordered and misspelt titles; without a session everything is 401; a user without permissions
sees only their own plays, no addresses, no paths, nobody else's recap, and cannot write; cross-origin
writes are refused; invalid settings are 400 and change nothing; SQL-ish, oversized and odd input never
produces a 500; path traversal finds nothing; security headers are present; a backup is written,
downloads whole *when the client asks for compression* (the 0.10.0 bug), contains no secret, restores
without duplicating, and only accepts its own file names; every endpoint meets its time budget; 100
concurrent requests are answered; the page shell stays small. Afterwards: SQLite integrity check, and
no ERROR or panic in the server log.

**browser**: every route at 1440 and 390 px, as an administrator and as a user without permissions:
no exception, no console error, no failed API call, no "null"/"undefined"/"NaN" on screen, no sideways
scrolling, nothing sticking out of the page, every table sortable, every control has an accessible
name, images have alt text. Journeys: title → cast member → Esc; recap face → person; year switch;
table sort A–Z / Z–A / reset with `aria-sort`; server-side sort survives a reload; Ctrl+Space finds a
misspelt title; play details and Esc; the empty "Now playing" box; a backup downloaded by the browser
is complete; signed out, nothing leaks.

**docker**: builds the image (its last stage anew, so that it has today's Alpine packages and not the cache's) and runs it the way someone who has never seen the project does: a data
folder that does not exist yet (Docker creates it as root: the 1.0.0 bug), a restart, `PUID`/`PGID`,
`--user`, an unwritable folder (must fail within seconds and say how to fix it), the CLI through the
entrypoint, and signed-in pages in a browser in both layouts: the web UI is built while the image is, so a script it
lacks shows nowhere else. Lesson kept: test on folders Docker creates, not on ones that already exist on this machine.

## Screenshots

`qa/run.sh screenshots` retakes every picture the README uses. It starts the throwaway instance with the
*showcase* data on top of the usual demo data (`qa-seed showcase`: one play recorded live with a
full timeline, a few evenings of people watching together, a library that has been synced), regenerates the
demo data when it is more than half a day old so "the last 30 days" is full, waits for the two pretend
streams to show up, and writes straight into the docs repository's `docs/assets/screenshots/` (`../docs`). Each shot is refused if the page prints
null/undefined/NaN, has a broken image, does not show what it is supposed to be about, or does not carry
the current version in the corner.

So the order for a release that should have fresh pictures is: bump the version, build, *then* shoot.
Look at the files before committing them. The tool and the fake data stay here; only the PNGs are
part of the docs repository. To add a picture, add an entry to `SHOTS` in `checks/screenshots.mjs` and reference
`assets/screenshots/<name>.png` from a docs page. `SHOTS_OUT=/tmp/x qa/run.sh screenshots` writes elsewhere, and
`SHOTS_ONLY=tautulli,recap` retakes only those.

Beside the README's pictures the tool keeps a **gallery** (`assets/screenshots/gallery/`, `SHOTS_ONLY=gallery`): every
desktop menu style (the rail also open, the command bar searching, one sidebar on the right) and every phone menu
closed and open, each on another page. A style is put on through the localStorage keys `lib/state.ts` reads; a phone shot
is 390×844 at twice the pixels with touch, and is not held to the version, because a phone's menu takes the status
bar's place. Not every picture there is in the README; they are there to be picked from.

And **every page** (`assets/screenshots/pages/desktop|mobile/`, `SHOTS_ONLY=pages`): each page once, in its default view
(Settings and Server on the section they open on), signed out for the sign-in page, top to bottom. A whole page is taken
by making the window as tall as the page (`stretch`, at most 14,000 px), never with Puppeteer's `fullPage`, which paints
past the window: the sidebar, the status bar and the tab bar stayed where the first screen had them, half way down, lazy
posters never loaded, and the recap's chapters, which arrive as they are scrolled to, were missing. The pictures are then
rewritten in 256 colours (`qa-check squeeze`): 20 MB for the set as the browser writes it, about 8 MB after. The patch
notes and the licences are their first screen only. The run takes about six minutes. An entry's `setup` runs before its page opens (the Tautulli shot
uploads an invented Plex backup there), its `before` once the page is ready (it draws the wires).

Taking screenshots is also a good bug finder: the first run found a copy button that had wrapped under its
value and a table header cut off on a desktop, and both are browser checks now.

## Adding a check

`checks/lib.mjs` is the whole framework: `await check('what should be true', async () => { … })`, with
`ok(path)`, `call(path, {as, method, body})`, `assert`, `eq`. The UI's scripts are bundled: a check that looks at a component from
the inside uses the harness (`AGENTS.md`, "The web UI from the inside"), and one about a rule alone goes into `pure.mjs`. When a bug is fixed, add the check that
would have caught it. A new page goes into `ROUTES` in `browser.mjs`; a new endpoint into `ENDPOINTS`
in `api.mjs`. A new live-transport scenario is an `sc_*` function in `socket.sh`, named in `STARTS`
(longest first) and in `ORDER` (how it prints); inside it, reach for `awaits`/`await_log`/`await_plays`
rather than a sleep. `checkAll` runs checks that share nothing across several pages at once.

Needs: a Rust toolchain, `sqlite3`, Node 22+ with npm (finstats' web UI is built first), a Chromium-family browser (`QA_BROWSER=/path` if it is
not found), and `python3` for finstats' own licence generator, which the static stage runs.
