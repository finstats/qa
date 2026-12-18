# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is, and the two repositories

`qa/` is the local release gate for **finstats**, the playback-statistics server in the
parent directory (Rust, with a web UI written as React in TypeScript, `ui/`, and bundled into the binary). It is the
`finstats/` folder of the public QA repository (`../qa`, beside finstats, with `finui/` and `finmotion/` beside this one),
and `finstats/qa` is a link to it that finstats ignores (`/qa`), so nothing here can be committed there. Paths in the
checks go through the link: run.sh exports `QA_ROOT`, and a check that reads finstats does so from it.

- **This repository is public, so every value in it is invented**: names, titles, addresses, keys
  and device names come from `tool/seed` and `tool/mock`, never from a real Jellyfin, a real export,
  a real network or the machine a run happened on. A fault seen on a real server becomes a fixture of
  the same shape, written by hand. `qa-check privacy` holds this suite to the live database exactly as
  it holds FinStats, and run logs (`logs/`) are not committed because they describe the machine.
- The suite is a *local tool*. It reads the parent checkout and never writes to it, except
  the docs repository's screenshots (`../docs/docs/assets/screenshots/`) on the `screenshots` stage.

## finstats is written test-first, and this suite is the other half of it

**Every change in finstats follows Red–Green–Refactor.** No production code is written before a
failing test asks for it: one small test for the next slice, run and seen to fail *for the right
reason*; the least code that makes it pass; then the clean-up with the bar green. A test that passes
the moment it is written proves nothing; make it demand something real. A bug fixed is a bug that
first gets a test reproducing it.

**Where the failing test goes is the division of labour between the two repositories.** Pure logic
(a guard, a parser, a permission rule) is a `#[cfg(test)]` module next to the code in finstats, and
`cargo test` is half a second. Behaviour only observable from outside (an endpoint, an auth
boundary, the collector on a real socket, wrong data from Jellyfin, a page in a browser) gets its
failing check **here, first**. So this suite is not a net under finished work; it is where the Red
half of that cycle lives for everything the unit tests cannot reach.

Three habits follow, and each of them came from getting it wrong:

- **Prove a new check fails against the bug.** A check written after the fix is a check nobody has
  seen fail. Re-introduce the fault (delete the guard, revert the one condition), watch the check
  go red, then put it back. Both checks added on 2026-09-25 were verified that way.
- **When a bug escapes the suite, the escape is part of the bug.** Fix the mock that flattened the
  cases or the fixture too small to trip the guard in the same change, not later. A library read
  halted a real install every two and a half minutes while the stage written for exactly that fault
  passed, because the mock answered every query identically.
- **Do not delete a check to make the bar green.** `run.sh`'s allow-list for deliberate server errors
  is the honest way to let a provoked failure through; silencing a real one is not.
- **Every behaviour gets a check, not only the ones a bug once broke** (the owner, 2026-10-06: "cover
  every inch"). `qa/run.sh coverage` says how close the suite is: every line of finstats, Rust and UI,
  that no check ever runs, in `logs/coverage-<when>.txt`, with the two totals held to `baseline.json`
  so they can only go up. A line in that report is a check not written yet; one no check can reach is a
  line to delete. Coverage proves a line ran, not that anything looked at what it did, so a new check
  asserts what the line is for, and is seen to fail with the line broken, like any other.

## Git conventions

The same rules as the finstats repository, because a history is only worth keeping if it reads like
one, with one difference at the end.

- **Conventional-commit subjects, with a scope where one fits**: `feat(api):`, `fix(socket):`,
  `test(browser):`, `refactor`, `docs:`, `chore:`. The scope is the stage, check or fixture it
  touches. The subject says *what* changed; the body says *why*.
- **No LLM attribution of any kind.** No `Co-Authored-By:` for Claude or any model, no session link,
  no "Generated with…" line, in a commit message or anywhere else, regardless of what a tool
  defaults to.
- **One logical change per commit**, standing on its own, however many files it touches. A check
  added for a bug and the mock fix that let it catch the bug are one change; docs may follow as
  their own `docs:` commit.
- **Commit as work lands**, not in one heap at the end.
- **One commit identity**: the repository's usual author; do not introduce a second.
- **Commits are made in the QA repository** (the link reaches it: `git -C qa add <paths> && git -C qa commit`), with
  the stage or check as the scope.
- **Pushing follows finstats, never leads it** (the owner, 2026-12-18): nothing here is pushed while work is in
  progress. Once the owner has pushed finstats, push the QA repository's commits right after, without asking again, so
  the checks on GitHub match the code on GitHub. The one exception: a check that shows an embargoed security finding
  stays unpushed until the fix is released.

`checks/static.sh` polices these for finstats *and* for this repository: attribution, one identity,
conventional subjects, no value from the live database, nothing left uncommitted, and, once finstats' branch is
pushed, nothing in the QA repository left unpushed.

## Commands

`run.sh` builds what it runs before any stage starts (finstats with `cargo build --release` in the
parent, a no-op when nothing changed, and the suite's own Rust tools in `qa/tool`), so every stage of
one run tests the same binary:

```sh
qa/run.sh                            # static firstrun badjellyfin socket api escalation browser finui docker (~70 s)
qa/run.sh finui                      # FinUI's repository beside finstats (../finui, or FINUI_DIR): checks, tests, files, site
qa/run.sh finmotion                  # FinMotion's repository beside finstats (../finmotion, or FINMOTION_DIR): its QA (finmotion/qa, a repository of its own), finstats' copy
qa/run.sh static                     # no server needed: build, unit tests, lint budget, JS, hygiene
qa/run.sh api browser                # several stages share one throwaway instance
qa/run.sh --fresh api                # rebuild the generated demo data first (~130 MB, in .cache/)
qa/run.sh serve                      # leave the instance up to poke at by hand; Ctrl+C removes it
qa/run.sh screenshots                # rewrite ../docs/docs/assets/screenshots/*.png, then look at them yourself

QA_ONLY=pause_is_not qa/run.sh socket    # one live-transport scenario, by substring of its sc_ name
QA_TIME=1 qa/run.sh api                  # what each section cost; read this before optimising
QA_JOBS=8 QA_BROWSER_WORKERS=5           # parallelism of socket scenarios / browser contexts
QA_APP_PORT=9300 QA_JF_PORT=9301 QA_ARR_PORT=9302 QA_SINK_PORT=9303 QA_PORT_SHIFT=2000 qa/run.sh
                                          # beside another checkout's run: every port moved, and the docker stage's names with them
QA_BROWSER=/path/to/chrome                # when no Chromium-family browser is found
SHOTS_OUT=/tmp/x qa/run.sh screenshots    # write the pictures somewhere else
SHOTS_ONLY=tautulli qa/run.sh screenshots # retake only the named pictures
QA_BIN=/path/to/mutant qa/run.sh escalation   # another build: a guard broken on purpose, to see its check go red
                                          # (read by every stage that starts finstats: api, browser, socket, badjellyfin, firstrun, cli)
QA_JS_COVERAGE=<dir> qa/run.sh browser    # each browser part writes which bytes of the UI ran (what the coverage stage reads)
QA_BROWSER_PARTS=4                        # the browser stage's parts, each on an instance of its own
QA_TOOLS_PREBUILT=1                       # skip building qa/tool (while one of its crates is mid-edit)
qa/run.sh torture                        # the database tortured, on ports 8601-8602 (after api and browser in a full run)
qa/run.sh cli                            # the command line, against data folders of its own (in the everyday gate)
qa/run.sh coverage                       # ~10 min, alone: an instrumented build through every stage that starts finstats;
                                         # every line never run in logs/coverage-<when>.txt, totals held to baseline.json
qa/run.sh soak                           # CPU/memory/threads/files over time, and the web app clicked through (8611-8613)
```

To iterate on one of those without paying
for a fresh instance each time, leave one running and drive the stage script directly. Note that
`QA_SERVE_ENV` does not export `ARR_BASE` or `QA_JF_PORT`, which `api.mjs` also reads:

```sh
QA_SERVE_ENV=/tmp/qa.env qa/run.sh serve &          # prints the tokens and the data dir
source /tmp/qa.env
ARR_BASE=http://127.0.0.1:8193 QA_JF_PORT=8192 node qa/checks/api.mjs
node qa/harness/build.mjs                            # the pages' scripts with the checks' entry: after every change in ui/
node qa/checks/browser.mjs                           # every part; QA_SHARD=1/4 runs one, QA_ONLY=<words> the checks named so
```

Needs a Rust toolchain, `sqlite3`, Node 22+ with npm and a Chromium-family browser (for the browser stages),
Docker for the `docker` stage, and `python3` only because finstats' own generators
(`tools/make-third-party.py`, `tools/make-languages.py`) are Python. `npm install` after a clone (`node_modules/`, `.cache/` and
`tool/target/` are ignored for size).

## The web UI from the inside (`harness/`)

finstats' pages are TypeScript in `ui/src`, bundled by `ui/build.mjs` into `web/assets/js/` with names that change with what
is in them, so no check imports a module by its address or names a chunk.

- **In a page**: `open(token, w, h, null, { harness: true })` (or `withHarness(page)`) hands that page another build of the
  same UI, the app as it ships with one entry more, `harness/qa.tsx`, kept in `.cache/harness` and never in `web/`. The page's
  code then says `const qa = await import('/assets/js/qa.js')`: `qa.h`, `qa.render(node)` (drawn when it answers; `.el`,
  `.remove()`), `qa.held(Component, props)` (its props changed with `.set({…})`), and the components and functions a check
  needs; export another there when one is missing. It shares every module with the app on that page: the same tooltip,
  toasts and dialogs. Every page that is only looked at gets what ships.
- **In node**: `load('lib/when', 'recap/pace')` and `run('…a little TSX…')` (`harness/node.mjs`) bundle pure modules as the
  app is and import them: `i18n.mjs`, `pure.mjs`.
- **What the server sends**: `scripts(entry)` (`lib.mjs`) follows the chunks an entry loads, `layouts()` the two main.js
  chooses between.
- **React draws a moment after the press.** A check that clicks and reads in one `evaluate` reads what stood there before:
  press, then wait for what the press is for (`until`).
- `run.sh` builds the UI before anything (and runs `npm ci` when the packages are not the lock file's), and the harness for
  the browser stage alone: a second browser run from this folder would replace the first one's scripts under it.
- While `.cargo/config.toml` has Cargo take FinUI and FinMotion from the checkouts beside finstats, the finui and finmotion
  stages say so in yellow instead of comparing commits, and the docker stage builds through `local-image.sh`.

## The Rust tools (`tool/`)

Everything the suite needs that is not a browser or an HTTP client is Rust, one binary per job, in a
cargo workspace of its own (`tool/Cargo.toml`, built into `tool/target/release`, which run.sh exports
as `QA_TOOLS`). Their unit tests run in the static stage.

- **`qa-check`**: the static rules: `covered`, `routes`, `hosts`, `privacy`, `own-data-dir`,
  `third-party`, `versions`, `tags`, `workflow`, `docs-image`, `css-braces`. Also small readings for the shell stages, so no stage
  shells out to Python or Node: `json <path>…` prints fields as Python's `print` did (`True`, `None`),
  and `task`, `backups`, `recap-chapter`, `requests`, `gaps`, `count`, `heatmap-hour`, `status-shape`,
  `logins-left`, `zip` read one answer each; `squeeze` rewrites screenshots as 256 colours; `record`, `extend`, `compact` and `load-row` write the
  capacity stages' lines. `acks` is the torture stage's judge after a kill -9 in a storm of writes:
  every write finstats acknowledged is still there, or which were lost. A rule answers `Ok(note)` or
  `Err(why)`; exit 1 prints the why.
- **`qa-seed`**: the generated data. `demo` and `people` build the cached seed (`.cache/seed`), the
  others seed each instance (`playback`, `together`, `geo`, `showcase`), and `bulk` and `corrupt`
  serve the endurance stages. `demo` and `bulk` write, byte for byte, the files the Python generators
  wrote (the checks were written against that data), so `pyrandom.rs` is CPython's `random` (MT19937,
  its seeding, `choice`, `choices`, `sample`, `shuffle`) and `pyjson.rs` its `json.dumps`, each with
  unit tests pinning values CPython printed. Keep every draw in the order it is made. **A seeder
  produces the same data at every hour it runs**: `geo` once chose which play to copy by the clock and,
  at 42 of 87 times of day, copied a play another seeder had planted: "Broken Reel" stretched to 50
  minutes left the list of files that never play, and checks failed or passed with the hour.
- **`qa-mock`**: the pretend servers (below): `jellyfin`, `jellyfin-breakable`, `arr`, `notify`.
- **`qa-load`**: many clients at once against one finstats: `storm` (the torture stage's heavy reads
  and acknowledged writes, each acknowledgement on disk before the next request, for `qa-check acks`)
  and `http` (the capacity stages' people using the web app, with latency percentiles).

What is still JavaScript drives a browser or speaks HTTP as a checker (`api.mjs`, `escalation.mjs`,
`mcp.mjs`, `browser.mjs`, `screenshots.mjs`, `soak-browser.mjs`); what is still Bash orchestrates.

## How a run is put together

**`run.sh` is the orchestrator and holds every port.** The instance under test is `:8191`, its
pretend Jellyfin `:8192`, pretend Sonarr/Radarr/Seerr `:8193`, a pretend notification sink `:8194`;
`badjellyfin` and `docker` bring their own. `start_instance` is the whole setup: copy the generated
seed out of `.cache/` into a temp dir, write Jellyfin's URL and key plus an admin and a non-admin
session straight into the SQLite file, seed places and services, start the mocks, wait for them to
answer, start finstats, and export `BASE`, `ADMIN_TOKEN`, `USER_TOKEN`, `ADMIN_ID`, `USER_ID`,
`QA_DB`, `QA_DATA`, `ARR_BASE`, `SINK_BASE`, `QA_LOG`. Everything is deleted on exit by a trap.

**Stages that share nothing run at the same time.** Every stage but `api` has ports of its own, so
when more than one is asked for they are started in the background (`alongside`) and joined at the
end, each printing how long it took; `api` runs in the foreground meanwhile. The suite therefore
costs its slowest stage, not the sum. `escalation` runs on an instance of its own (`escalation_alone`,
+600 on the ports) beside `api` (it leaves an instance as it found it, so it never needed to follow
it), and each instance gets the same aftermath checks (an intact database, no unexplained error in
the log). `mcp` has one too (`mcp_alone`, +900): it calls every tool, those that change something as well, and fails when a
tool is added to finstats and not called there. **The browser stage is four parts** (`QA_SHARD=i/n`, `browser_part`), each on an instance
of its own (+300, +305, +310, +315): the sweeps and the map; the journeys in three runs of about a
minute, cut only where the next journey opens a page of its own; light mode with the last. One after
the other they were 224 s, the critical path of the whole gate.

**`checks/lib.mjs` is the entire test framework** for the Node stages: `check(name, fn)` prints a
line and counts, `checkAll(tasks, workers)` runs read-only checks several at a time and prints them
in the given order, `call`/`ok` are fetch with a session (`as: 'admin' | 'user' | null`), `from`
makes a request from a chosen local address (the sign-in limiter counts per address, so this is how
"another address is unaffected" is provable on one machine), `waitForTask` polls `/api/tasks`,
`finish` sets the exit code. Shell stages (`socket.sh`, `badjellyfin.sh`, `docker.sh`) have their own
`ok`/`bad` pair and a `$fail` flag.

**The mocks are the interesting part of the fixtures.** `qa-mock jellyfin` is a well-behaved server
with two streams playing. `qa-mock jellyfin-breakable` takes `/qa/<what>?mode=…` switches at runtime
so a stage can make Jellyfin misbehave mid-run (`empty`, `garbage`, `shrink`, `wrongtypes`), and
`LIB_ITEMS` / `LIB_SHAPE=tv` decide the library it serves. The well-behaved one takes
`/qa/policy?name=…&admin=&disabled=&gone=` to promote, demote, disable or delete somebody the way a
Jellyfin administrator would, logs every request finstats sent (`/qa/requests?since=n`), which is
how `escalation.mjs` proves the image proxy never asks Jellyfin for anything but an image, and takes extra
sessions at runtime (`POST /qa/extra` with a JSON array): an app that reports whatever it likes.
`qa-mock arr` plants other people's credentials (`PROBE_*`) where the real services put them.
`qa-seed bulk` writes a Jellystat file of N invented plays for the torture stage, cached in `.cache/`.
`checks/solo.sh` is what the stages that run a finstats of their own share (torture, soak): source it after setting `APP`
and `JF`. The shipped image uses musl, whose allocator returns large freed blocks at once; a glibc build of the host binary keeps
what a burst took (the recap cards ZIP: +50 MB, held), so memory numbers from the soak stage are the host binary's, not the image's. `qa-mock arr` and `qa-mock notify` stand
in for the services and for wherever notifications go, the latter recording what arrived.

**A mock must answer the query its subject really sends.** The breakable Jellyfin once ignored
`IncludeItemTypes`, so the library read's two passes (every item, then cast and crew of films and
shows only) looked identical to it; a bug where the removal guard was handed the second count was
invisible to the stage written for exactly that fault, while halting a real install every two and a
half minutes. Where a mock answers something simpler than the real thing, whole classes of bug become
untestable.

## The design rules that keep it fast

A gate nobody wants to wait for is a gate that gets skipped.

- **Wait for the thing, not for a duration.** `socket.sh`'s `awaits` / `await_log` / `await_plays`
  poll ten times a second for the state they expect. A `sleep` is only ever for *measuring a window*,
  where the point is that nothing happened, and then only as long as still catches the bug.
- **A minute-long proof belongs in Rust, not on the wire.** The read-storm proof needed two real
  minutes of watching; it is now a unit test walking seven simulated minutes through the collector's
  own objects in microseconds. What stays here is what only the shipped binary can show. Whenever a
  check is slow because it is waiting out one of the collector's own clocks, this is the move.
- **`QA_TIME=1` before optimising anything.**

## Adding to it

When a bug is fixed, add the check that would have caught it, and where the suite failed to catch
it, fix that too (a mock that flattened the cases, a fixture too small to trip a guard).

| what | where |
|---|---|
| a page | `ROUTES` in `browser.mjs` (swept at 1440 and 390 px, as admin and as a user without permissions) |
| an endpoint | `ENDPOINTS` in `api.mjs`, and the auth table; `qa-check covered` fails on a route nobody classifies |
| a live-transport scenario | an `sc_*` function in `socket.sh`, named in `STARTS` (longest first) and `ORDER` (print order) |
| a screenshot | `SHOTS` in `screenshots.mjs`, referenced from finstats' `README.md`; or `desk()` / `phone()` / `opened()` for the gallery, or a row of `PAGES` for a whole page |
| a deliberate server error | the allow-list in `run.sh`'s `aftermath` |
| a static rule | a function in `tool/check`, a subcommand in its `main.rs`, a `check` line in `static.sh` |

`checkAll` is only for checks that share nothing and write nothing; each is handed its worker's own
page. `baseline.json` holds the clippy warning budget: lower it when some are cleaned up, never
raise it casually.

The static stage is where the cross-cutting rules live, as `qa-check` subcommands: `routes` (every
route in the docs repository's `docs/finstats/api.md`), `covered` (every route and permission exercised here), `hosts` (the UI loads
nothing from other hosts), `privacy` (reads the *live* database read-only and fails if any of its
values (server name, Jellyfin address, user names, addresses) appears in a tracked file or commit message
of finstats or of this suite; every file is read once and every value looked for in one pass, where the Python read
each file once per value and took 8.7 s), `third-party` (the licence notice matches a fresh run of its
generator, by meaning, since the generator's order is not stable); and `downgrade.sh`. The compiler
(`npm run check` in `ui/`) is the judge of the UI's names and props, and what finstats' own unit tests read
of `ui/src` (`src/tsx.rs`: catalogue keys, English left in JSX, colours, markup made of a text) is not written twice here. **A rule ported or changed is proved both ways**: the same answer as before on the real
checkout, and red, with the same message, on a copy broken on purpose.
