#!/usr/bin/env bash
# finstats QA: everything that should be true before a release, in one command.
#
#   qa/run.sh              the everyday gate: every stage but torture and soak (the live transport runs alongside the rest)
#   qa/run.sh static       build, unit tests, lint budget, the UI's types, repo hygiene   (no server needed)
#   qa/run.sh firstrun     the first five minutes: an install nobody has set up yet, and the wizard
#   qa/run.sh cli          the command line: version, help, backup, restore, imports, relink, and a mistyped command
#   qa/run.sh geo          geolocation from a real .mmdb of invented places: what is placed, how, and what is refused
#   qa/run.sh upgrade      an update from the published release: nothing lost, killed half way, a full disk, and the way back
#   qa/run.sh badjellyfin  wrong data from Jellyfin: keep the data, halt cleanly, recover; never a silent wipe
#   qa/run.sh socket       the live transport: pushed, camelCase, no socket, one that dies, one that goes quiet
#   qa/run.sh api          every endpoint: shape, permissions, hostile input, speed  (throwaway instance)
#   qa/run.sh escalation   a user trying to become an administrator, alone (the api stage runs it too, on an instance of its own)
#   qa/run.sh live         the live channel (2.3.0): who may open it, what it carries to whom, and that it costs no read
#   qa/run.sh mcp          an AI assistant's way in (2.5.0): the protocol in each version, who is let in, and every tool held to the API
#   qa/run.sh i18n         the languages: choosing one, plurals, placeholders, the patch notes in each             (no server needed)
#   qa/run.sh pure         the web UI's rules that are nothing but rules: the now playing clock, the charts' way between ranges
#   qa/run.sh endurance    torture, then soak: minutes each, one after the other. Not part of the everyday gate;
#                          run it before a release and after work on the database or on anything long-running
#   qa/run.sh torture      the database, tortured: kill -9 mid-write, a full disk, damaged files, 120,000 plays
#   qa/run.sh coverage     how much of finstats the suite runs, and every line it never does; held to baseline.json
#                          (~10 min, alone: it runs the stages that start finstats against an instrumented build)
#   qa/run.sh soak         CPU, memory, threads, open files over time: idle, playing, page after page, the web app
#   qa/run.sh browser      every page in a real browser, desktop and phone           (throwaway instance)
#   qa/run.sh docker       the image as strangers run it: fresh root-owned data folder, PUID/PGID, --user
#   qa/run.sh screenshots  regenerate the screenshots (../docs/docs/assets/screenshots) from the demo data (then look at them, and commit them yourself)
#   qa/run.sh serve        start the throwaway instance and leave it running, to look at by hand
#   qa/run.sh --fresh ...  rebuild the generated demo data first
#
#   QA_JOBS=n              live-transport scenarios at a time (default 8)
#   QA_BROWSER_WORKERS=n   browser contexts auditing pages at a time (default 5)
#   QA_PORT_SHIFT=n        every fixed port moved by n, to run beside another checkout (with QA_APP_PORT and its neighbours)
#   QA_TIME=1              print how long each section of the api and browser stages took
#
# Nothing here touches ./data or the running container. Each run builds its own instance from
# generated, invented data (qa/fixtures) in a temp dir, against a mock Jellyfin, and deletes it after.
# It is the finstats/ folder of the QA repository, linked into a finstats checkout as qa/ (../qa/link.sh).
set -uo pipefail

HERE="$(builtin cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(builtin cd "$HERE/.." && pwd)"
# Run as finstats/qa/run.sh the folder above is finstats; run from the QA repository itself, finstats is beside it.
if [ ! -f "$ROOT/Cargo.toml" ] && [ -f "$ROOT/../finstats/Cargo.toml" ]; then ROOT="$(builtin cd "$ROOT/../finstats" && pwd)"; fi
ROOT="${QA_ROOT:-$ROOT}"
if [ ! -f "$ROOT/qa/run.sh" ] || [ "$(builtin cd "$ROOT/qa" && pwd -P)" != "$(builtin cd "$HERE" && pwd -P)" ]; then
  echo "qa/run.sh: $ROOT/qa is not this suite; run link.sh at the top of the QA repository first (or set QA_ROOT)" >&2; exit 2
fi
# The checkout this run is for, as it was reached: qa/ may be a symlink from another worktree, and node resolves a
# script's own path through it, so a check that found finstats from its own file would read the other checkout.
export QA_ROOT="$ROOT"
QA="$ROOT/qa"
SEED="$QA/.cache/seed"
# QA_BIN runs the stages this script starts itself (api, escalation, browser, serve) against another
# build: a mutant with a guard broken on purpose, to watch the check written for that guard go red (see
# "Prove a new check fails against the bug" in CLAUDE.md). socket, firstrun and badjellyfin read it too.
BIN="${QA_BIN:-$ROOT/target/release/finstats}"
# Every port this suite binds, in one place, because stages run at the same time and the one that
# loses a clash says only "address already in use" or, worse, quietly talks to the other stage's
# instance and fails on what it finds there. Verified against every default in qa/, not from memory:
#
#   8191-8195  the shared instance: app, Jellyfin, the arr services, the notify sink and its mail
#              server on SINK+1                                                       (start_instance)
#   8291-8330  the live transport: 8291+2i and 8292+2i for twenty scenarios        (checks/socket.sh)
#   8391-8394  the first-run wizard, on an install nobody has set up, and again in a browser (checks/firstrun.sh)
#   8396-8397  the published demo, served from a copy of the `demo` branch, and a catcher for anything leaving it (checks/demo.mjs)
#   8491-8510  the browser stage's four instances, +300, +305, +310, +315 on the shared one (browser_alone, below)
#   8590       the image stage's container                                     (checks/docker.sh)
#   8791-8795  privilege escalation's own instance, +600 on the shared one  (escalation_alone, below)
#   8991-8995  the live channel's own instance, +800 on the shared one       (live_alone, below)
#   9091-9095  the MCP server's own instance, +900 on the shared one         (mcp_alone, below)
#   8601-8602  the database torture stage: its finstats and its pretend Jellyfin    (checks/torture.sh)
#   8611-8613  the soak stage: its finstats, its pretend Jellyfin, one whose socket dies (checks/soak.sh)
#   8631-8632  the update from a published release: one finstats at a time and its pretend Jellyfin (checks/upgrade.sh)
#   8636       the start that must refuse a newer database, in the static stage           (checks/downgrade.sh)
#   8720       FinUI's site                                                      (checks/finui.mjs)
#   8621-8622  geolocation from a real database file: its finstats and pretend Jellyfin      (checks/geo.sh)
#   8891-8892  wrong data from Jellyfin, and 8901-8902 for its television library (badjellyfin.sh)
#
# 8295 used to be the image stage's port, which is also scenario 2 of the live transport: the two
# run at the same time, and which of them got the port was down to timing.
APP_PORT="${QA_APP_PORT:-8191}"
JF_PORT="${QA_JF_PORT:-8192}"
ARR_PORT="${QA_ARR_PORT:-8193}"
SINK_PORT="${QA_SINK_PORT:-8194}"
export BASE="http://127.0.0.1:$APP_PORT"
# QA_PORT_SHIFT=n moves every other port of the map by n, so that two checkouts can run the suite at the same time (the
# shared instance and what follows it move with QA_APP_PORT and its three neighbours). Two runs of one fixed-port stage
# do not fail on the port: they kill, start and ask each other's finstats, and both answers are worthless (2026-12-17).
shift_by="${QA_PORT_SHIFT:-0}"
export QA_FIRST_APP_PORT="${QA_FIRST_APP_PORT:-$((8391 + shift_by))}" QA_FIRST_JF_PORT="${QA_FIRST_JF_PORT:-$((8392 + shift_by))}"
export QA_FIRST_WIZ_APP_PORT="${QA_FIRST_WIZ_APP_PORT:-$((8393 + shift_by))}" QA_FIRST_WIZ_JF_PORT="${QA_FIRST_WIZ_JF_PORT:-$((8394 + shift_by))}"
export QA_SOCK_APP_PORT="${QA_SOCK_APP_PORT:-$((8291 + shift_by))}" QA_SOCK_JF_PORT="${QA_SOCK_JF_PORT:-$((8292 + shift_by))}"
export QA_BAD_APP_PORT="${QA_BAD_APP_PORT:-$((8891 + shift_by))}" QA_BAD_JF_PORT="${QA_BAD_JF_PORT:-$((8892 + shift_by))}"
export QA_GEO_APP_PORT="${QA_GEO_APP_PORT:-$((8621 + shift_by))}" QA_GEO_JF_PORT="${QA_GEO_JF_PORT:-$((8622 + shift_by))}"
export QA_UPGRADE_APP_PORT="${QA_UPGRADE_APP_PORT:-$((8631 + shift_by))}" QA_UPGRADE_JF_PORT="${QA_UPGRADE_JF_PORT:-$((8632 + shift_by))}"
export QA_DOWNGRADE_PORT="${QA_DOWNGRADE_PORT:-$((8636 + shift_by))}" QA_DOCKER_PORT="${QA_DOCKER_PORT:-$((8590 + shift_by))}"
export DEMO_PORT="${DEMO_PORT:-$((8396 + shift_by))}" QA_FINUI_PORT="${QA_FINUI_PORT:-$((8720 + shift_by))}"

FRESH=0; STAGES=()
for a in "$@"; do case "$a" in --fresh) FRESH=1 ;; endurance) STAGES+=(torture soak) ;; *) STAGES+=("$a") ;; esac; done
# Every stage but api runs on ports of its own and is forked (see `alongside`); api runs in the
# foreground while they do, and the forked ones are joined at the end. The longest start first, so
# they overlap the most. The order below is dispatch order, not the order results print in.
# Torture and soak are not in it (2026-09-29): minutes each, and they must run one after the other once the rest is
# done, which made the everyday gate 12-14 minutes where it had been about 90 s. They are `qa/run.sh endurance`.
[ ${#STAGES[@]} -eq 0 ] && STAGES=(socket docker browser live mcp static firstrun cli geo badjellyfin upgrade finui finmotion demo i18n pure api)

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
FAILED=()
PIDS=()
WORK=""
APP_PID=""; WANT_TORTURE=0; WANT_SOAK=0
# Stages started in the background: name, pid and log each, joined in this order at the end.
BG_NAMES=(); BG_PIDS=(); BG_LOGS=()
cleanup() { for p in "${PIDS[@]:-}" "${BG_PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done; [ -n "$WORK" ] && rm -rf "$WORK"; rm -f "${BG_LOGS[@]:-}" 2>/dev/null; }
trap cleanup EXIT

# The suite's own tools are Rust (qa/tool): the static rules, the demo data and seeds, the pretend
# servers. Built once here, before anything forks, into their own target directory.
export QA_TOOLS="$QA/tool/target/release"
build_tools() {   # QA_TOOLS_PREBUILT=1: use what is in qa/tool/target as it is (while a crate is mid-edit)
  [ "${QA_TOOLS_PREBUILT:-0}" = 1 ] && return 0
  cargo build --release -q --manifest-path "$QA/tool/Cargo.toml" || { echo "the QA tools (qa/tool) do not build"; return 1; }
}
# The web UI, which the binary holds: its packages where they are not the ones the lock file pins, then its build (a
# second, and no file is touched when nothing changed).
build_ui() {
  local ui="$ROOT/ui" out
  if ! node "$QA/harness/packages.mjs" "$ui"; then
    npm --prefix "$ui" ci --no-audit --no-fund --silent || { echo "the web UI's packages cannot be installed: npm ci in ui/"; return 1; }
  fi
  # With FinUI and FinMotion patched to the checkouts beside this one, the lock file that is committed is not the one cargo
  # wants, and the UI's build asks with --locked: cargo writes its own first (a change that is never committed).
  [ -f "$ROOT/.cargo/config.toml" ] && { (builtin cd "$ROOT" && cargo metadata --format-version 1 >/dev/null) || return 1; }
  [ -n "${QA_BIN:-}" ] && return 0
  out="$(npm --prefix "$ui" run --silent build 2>&1)" || { echo "$out"; echo "the web UI does not build: npm run build in ui/"; return 1; }
}
# The same build with the checks' own entry beside the app's (harness/), which the browser stage hands to the pages that
# look at a component from the inside: only for that stage, whose pages would lose their scripts if another run made it
# again under them. Made for a mutant (QA_BIN) too: it is the checks', not the binary's.
build_harness() {
  [[ " ${STAGES[*]} " == *" browser "* ]] || return 0
  local out; out="$(node "$QA/harness/build.mjs" 2>&1)" || { echo "$out"; echo "the checks' own entry does not build: qa/harness"; return 1; }
}
# And finstats itself, for the same reason: the stages that start first used to run whatever binary
# was there while the static stage rebuilt it underneath them, so one gate could test two builds.
# A no-op when nothing changed. QA_BIN (a mutant) is used as it is.
build_finstats() {
  [ -n "${QA_BIN:-}" ] && return 0
  (builtin cd "$ROOT" && cargo build --release -q) || { echo "finstats does not build: cargo build --release"; return 1; }
}

sha() { printf %s "$1" | sha256sum | cut -d' ' -f1; }

build_seed() {
  bold "Generating demo data (invented users, titles and addresses)"
  rm -rf "$SEED"; mkdir -p "$SEED/data/cache/img"
  "$QA_TOOLS/qa-seed" demo "$SEED" || return 1
  FINSTATS_DATA_DIR="$SEED/data" "$BIN" import-jellystat "$SEED/demo-backup.jsonl" | tail -1 || return 1
  "$QA_TOOLS/qa-seed" people "$SEED/data" || return 1
  rm -f "$SEED/demo-backup.jsonl"
  echo "${SEED_TODAY:-}" >"$SEED/day"
  FRESH=0   # built: a later start_instance in this run must not build it again
}

# The generated seed, built once and copied per instance. Settled before anything forks (below),
# because a stage that copies it while another rebuilds it copies half a seed; and under a lock,
# because two runs at once would otherwise both decide it is stale and remove it under each other.
ensure_seed() {
  [ -x "$BIN" ] || { echo "build first: cargo build --release"; return 1; }
  mkdir -p "$QA/.cache"; exec 9>"$QA/.cache/seed.lock"; flock 9
  settle_seed; local rc=$?
  flock -u 9; exec 9>&-
  return $rc
}
# The version of the database this binary makes: it makes one, in a folder that is gone again.
schema_of_binary() {
  local dir version; dir="$(mktemp -d)"
  FINSTATS_DATA_DIR="$dir" "$BIN" relink >/dev/null 2>&1
  version="$(sqlite3 "$dir/finstats.db" 'PRAGMA user_version' 2>/dev/null)"; rm -rf "$dir"
  echo "${version:-0}"
}
settle_seed() {
  # Screenshots show "the last 30 days": demo data that ends before yesterday would leave the right edge of every chart
  # empty. The seed says which day it was made up to: its file's own age is new again in every copy of this folder.
  if [ "${WANT_SHOWCASE:-0}" = 1 ] && [ "$(cat "$SEED/day" 2>/dev/null)" != "${SEED_TODAY:-}" ]; then FRESH=1; fi
  # A seed from before this binary's database is not used either: an instance writes its sessions into its copy before
  # finstats has opened it, so the update would come after them and sign everybody out.
  [ -f "$SEED/data/finstats.db" ] && [ "$(sqlite3 "$SEED/data/finstats.db" 'PRAGMA user_version')" -lt "$(schema_of_binary)" ] && FRESH=1
  # A seed older than the code that makes it is not the data the checks were written against. Any
  # source of qa-seed counts, not only the two that write the cached seed: a rebuild takes a second.
  [ -f "$SEED/data/finstats.db" ] && [ -n "$(find "$QA/tool/seed" -newer "$SEED/data/finstats.db" -name '*.rs' -print -quit)" ] && FRESH=1
  { [ "$FRESH" = 1 ] || [ ! -f "$SEED/data/finstats.db" ]; } && { build_seed || return 1; }
  return 0
}

# Is anything already listening there? Without this, an instance left over from another run (or a
# stage whose ports overlap) is simply *used*: the readiness check gets a healthy answer from the
# stranger, every session is refused because the tokens belong to this run, and the suite reports a
# hundred and sixty confusing 401s instead of one clear line. Seen once, and it cost an hour.
port_taken() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null && { exec 3<&-; return 0; }; return 1; }

start_instance() {
  ensure_seed || return 1
  for p in "$APP_PORT" "$JF_PORT" "$ARR_PORT" "$SINK_PORT" "$((SINK_PORT + 1))"; do
    port_taken "$p" && { echo "port $p is already in use, so this instance would be talking to somebody else's: see the port map at the top of run.sh"; return 1; }
  done
  WORK="$(mktemp -d)"; cp -r "$SEED/data" "$WORK/data"
  export ADMIN_TOKEN="qa-admin-$RANDOM$RANDOM" USER_TOKEN="qa-user-$RANDOM$RANDOM" QA_DB="$WORK/data/finstats.db" QA_DATA="$WORK/data"
  local alex sam now
  now=$(date +%s)
  # As finstats keeps an id since 2.5.0: the server's number in front of what Jellyfin calls them.
  alex="1:$(printf %s ualex | md5sum | cut -d' ' -f1)"; sam="1:$(printf %s usam | md5sum | cut -d' ' -f1)"
  export ADMIN_ID="$alex" USER_ID="$sam"
  sqlite3 "$QA_DB" "
    INSERT OR REPLACE INTO settings(key, value) VALUES ('jellyfin_url', 'http://127.0.0.1:$JF_PORT'), ('jellyfin_api_key', 'qa-secret-api-key'),
      ('library_synced_at', '$now'), ('settings', '{\"allow_user_login\": true, \"default_permissions\": [], \"public_ip_lookup\": false, \"backup_every_d\": 0}');
    INSERT INTO users(id, name, is_admin, updated_at) VALUES ('$alex', 'alex', 1, $now), ('$sam', 'sam', 0, $now)
      ON CONFLICT(id) DO UPDATE SET is_admin = excluded.is_admin;
    INSERT OR REPLACE INTO sessions(token_hash, user_id, user_name, is_admin, created_at, expires_at, ip, user_agent) VALUES ('$(sha "$ADMIN_TOKEN")', '$alex', 'alex', 1, $now, $((now + 86400)), NULL, NULL),
                                           ('$(sha "$USER_TOKEN")', '$sam', 'sam', 0, $now, $((now + 86400)), NULL, NULL);" || return 1
  if [ "${WANT_SHOWCASE:-0}" = 1 ]; then "$QA_TOOLS/qa-seed" showcase "$WORK/data" || return 1; fi
  # Places for the Security page. The seed may predate the newest migration: any CLI command applies it.
  FINSTATS_DATA_DIR="$WORK/data" "$BIN" relink >/dev/null || return 1
  # …and an update that forgets the last library read (2.2.0 does, to learn where multi-episode files end) must not
  # send this instance to a pretend Jellyfin that answers every library empty: the library here is the seed's.
  sqlite3 "$QA_DB" "INSERT OR REPLACE INTO settings(key, value) VALUES ('library_synced_at', '$now')" || return 1
  # Everybody here has had the welcome (once a person, since 2.3.0), so pages open on themselves; the welcome's own
  # journeys sign in somebody new.
  sqlite3 "$QA_DB" "INSERT OR IGNORE INTO welcomed(user_id, at) SELECT id, $now FROM users" || return 1
  # Plays recorded live, with the timeline events the playback insights read; after the migrations above.
  "$QA_TOOLS/qa-seed" playback "$WORK/data" || return 1
  # Evenings watched together; groups are detected when the instance starts.
  "$QA_TOOLS/qa-seed" together "$WORK/data" || return 1
  "$QA_TOOLS/qa-seed" geo "$WORK/data" || return 1
  # Albums and their artists for the music, which a library read would bring and the imported history does not.
  "$QA_TOOLS/qa-seed" albums "$WORK/data" || return 1
  # Keys in every state, where a page is looked at; the API's stages count the keys they make themselves.
  if [ "${WANT_KEYS:-${WANT_SHOWCASE:-0}}" = 1 ]; then "$QA_TOOLS/qa-seed" keys "$WORK/data" || return 1; fi
  # Sonarr, Radarr and Seerr: one pretend server, reached under base paths. (A second Radarr is added by the API checks.)
  export ARR_BASE="http://127.0.0.1:$ARR_PORT"
  sqlite3 "$QA_DB" "
    INSERT INTO services(kind, name, url, username, secret, created_at) VALUES
      ('sonarr', 'Sonarr', '$ARR_BASE/sonarr', NULL, 'qa-sonarr-key', $now), ('radarr', 'Radarr', '$ARR_BASE/radarr', NULL, 'qa-radarr-key', $now),
      ('seerr', 'Seerr', '$ARR_BASE/seerr', NULL, 'qa-seerr-key', $now);" || return 1
  # The ids the pretend Sonarr and Radarr know these titles by, so that calendars and requests find them in the library.
  sqlite3 "$QA_DB" "
    UPDATE items SET provider_ids = '{\"Tvdb\":\"371001\",\"Imdb\":\"tt9911001\"}' WHERE type = 'Series' AND name = 'Harbour Street';
    UPDATE items SET provider_ids = '{\"Tvdb\":\"371002\"}' WHERE type = 'Series' AND name = 'Low Orbit';
    UPDATE items SET provider_ids = '{\"Tvdb\":\"371003\"}' WHERE type = 'Series' AND name = 'Tiny Giants';
    UPDATE items SET provider_ids = '{\"Tvdb\":\"371004\"}' WHERE type = 'Series' AND name = 'The Rookery';
    UPDATE items SET provider_ids = '{\"Tmdb\":\"981003\",\"Imdb\":\"tt9921003\"}' WHERE type = 'Movie' AND name = 'Open Water Club';" || return 1
  PORT="$ARR_PORT" "$QA_TOOLS/qa-mock" arr >"$WORK/mock-arr.log" 2>&1 & PIDS+=($!)
  # Somewhere for notifications to go: a pretend webhook, Discord, ntfy and Gotify that records what arrives.
  export SINK_BASE="http://127.0.0.1:$SINK_PORT"
  PORT="$SINK_PORT" "$QA_TOOLS/qa-mock" notify >"$WORK/mock-notify.log" 2>&1 & PIDS+=($!)
  PORT="$JF_PORT" "$QA_TOOLS/qa-mock" jellyfin >"$WORK/mock.log" 2>&1 & PIDS+=($!)
  # finstats syncs the moment it starts: the pretend Jellyfin has to be answering by then.
  for _ in $(seq 1 100); do curl -sf "http://127.0.0.1:$JF_PORT/System/Info/Public" >/dev/null && break; sleep 0.05; done
  # The address lookup goes to the sink, never to the internet: a check that switches it on must not reach a real service.
  FINSTATS_PUBLIC_IP_URL="$SINK_BASE/ip" FINSTATS_DATA_DIR="$WORK/data" FINSTATS_BIND="127.0.0.1:$APP_PORT" TZ=Europe/London "$BIN" >"$WORK/finstats.log" 2>&1 & APP_PID=$!; PIDS+=($APP_PID)
  for _ in $(seq 1 100); do curl -sf "$BASE/api/status" >/dev/null && break; sleep 0.1; done
  curl -sf "$BASE/api/status" >/dev/null || { echo "finstats did not start:"; tail -20 "$WORK/finstats.log"; return 1; }
  export QA_LOG="$WORK/finstats.log"
}

# The browser stage is the longest thing in the suite (a real Chromium opening every page twice
# over), and once it has instances of its own it shares nothing with the rest. So it runs on its
# own ports, in subshells with their own temp directories and their own cleanup, and is joined at
# the end: the same trick as the live transport and the image, and the reason the suite costs its
# slowest stage rather than the sum of them.
#
# It is also four parts at once (QA_BROWSER_PARTS, see QA_SHARD in browser.mjs), each on an instance
# of its own: one after the other the parts were 224 s, the critical path of the whole gate.
#
# +300, because +100 landed on the live transport's own range and +200 on the first-run wizard's;
# then +5 per part. The notification sink takes its port *and the next one* for its mail server,
# so each part claims five.
browser_part() { # part, parts
  (
    local off=$((300 + 5 * $1))
    APP_PORT=$((APP_PORT + off)); JF_PORT=$((JF_PORT + off)); ARR_PORT=$((ARR_PORT + off)); SINK_PORT=$((SINK_PORT + off))
    BASE="http://127.0.0.1:$APP_PORT"
    PIDS=(); WORK=""; APP_PID=""
    # A subshell does not inherit the EXIT trap, so it needs its own or it leaves the mocks running.
    trap 'for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done; [ -n "$WORK" ] && rm -rf "$WORK"' EXIT
    WANT_KEYS=1 start_instance >/dev/null || { echo "browser part $1 could not start its instance"; exit 1; }
    QA_JF_PORT="$JF_PORT" QA_SHARD="$1/$2" node "$QA/checks/browser.mjs"
  )
}
browser_alone() {
  local parts="${QA_BROWSER_PARTS:-4}" pids=() logs=() rc=0 i
  for ((i = 0; i < parts; i++)); do logs+=("$(mktemp)"); browser_part "$i" "$parts" >"${logs[$i]}" 2>&1 & pids+=($!); done
  for ((i = 0; i < parts; i++)); do
    wait "${pids[$i]}" || rc=1
    [ "$parts" -gt 1 ] && printf '\n\033[2m-- part %s of %s\033[0m' "$((i + 1))" "$parts"
    cat "${logs[$i]}"; rm -f "${logs[$i]}"
  done
  return $rc
}

# How long a stage took, printed as its last line: the suite costs its slowest stage, so this is
# what says which one to look at next.
timed() { local t0=$SECONDS rc; "$@"; rc=$?; printf '  \033[2m(%s s)\033[0m\n' "$((SECONDS - t0))"; return $rc; }
stage() { # name, command...
  local name="$1"; shift
  bold "== $name"
  if timed "$@"; then printf '\033[32mPASS\033[0m %s\n' "$name"; else printf '\033[31mFAIL\033[0m %s\n' "$name"; FAILED+=("$name"); fi
}
# A stage that shares nothing with the rest (its own ports, its own temp directories) is started in
# the background and joined at the end, so the suite costs its slowest stage, not the sum of them.
alongside() { # name, command...
  local log; log="$(mktemp)"
  timed "${@:2}" >"$log" 2>&1 & BG_NAMES+=("$1"); BG_PIDS+=($!); BG_LOGS+=("$log")
  bold "== $1"; echo "  running alongside the rest; its checks come at the end"
}
# …when there is a rest. Asked for alone, a stage simply runs.
own() { if [ ${#STAGES[@]} -gt 1 ]; then alongside "$@"; else stage "$@"; fi; }
join_bg() { # join the background stages whose names are given, or all of them when none are
  local i
  for i in "${!BG_NAMES[@]}"; do
    local name="${BG_NAMES[$i]}"; [ -z "${BG_PIDS[$i]}" ] && continue
    if [ $# -gt 0 ]; then local want=0 n; for n in "$@"; do [ "$n" = "$name" ] && want=1; done; [ "$want" = 1 ] || continue; fi
    bold "== $name"
    wait "${BG_PIDS[$i]}"; local rc=$?
    cat "${BG_LOGS[$i]}"; rm -f "${BG_LOGS[$i]}"; BG_PIDS[$i]=""
    if [ "$rc" = 0 ]; then printf '\033[32mPASS\033[0m %s\n' "$name"; else printf '\033[31mFAIL\033[0m %s\n' "$name"; FAILED+=("$name"); fi
  done
}

# After the api or escalation checks, what they leave behind on an instance: an intact database, and
# a log with no error in it but the ones a check provokes on purpose. Those refusals are the point and
# are logged as errors; everything else is a real one. Keep this list to messages a check provokes.
aftermath() {
  local fail=0
  [ "$(sqlite3 "$QA_DB" 'PRAGMA integrity_check; PRAGMA foreign_key_check;')" = ok ] \
    && printf '  \033[32m✓\033[0m the database is intact after the run\n' || { printf '  \033[31m✗\033[0m the database is damaged after the run\n'; fail=1; }
  local errors; errors=$(grep -E 'ERROR|panicked' "$QA_LOG" | grep -vE 'task (restore|import|import_streamystats) failed: (This is not a FinStats backup|The uploaded file was empty|This does not look like a Jellystat backup|The backup is damaged at line|This does not look like a Streamystats backup|That is a Jellystat backup)|task geoip failed|task sync_upcoming failed: Sonarr, Radarr did not answer|(task backup|backup) failed: creating the backups folder: File exists')
  [ -z "$errors" ] && printf '  \033[32m✓\033[0m no errors or panics in the server log\n' \
    || { printf '  \033[31m✗\033[0m errors or panics in the server log\n'; printf '%s\n' "$errors" | head -20 | sed 's/^/      /'; fail=1; }
  return $fail
}

# Privilege escalation on an instance of its own, at the same time as the api checks: it plays
# somebody climbing the walls that stage checks, and leaves its instance as it found it, so it never
# needed to follow them. +600: clear of every other range in the port map above.
escalation_alone() {
  (
    APP_PORT=$((APP_PORT + 600)); JF_PORT=$((JF_PORT + 600)); ARR_PORT=$((ARR_PORT + 600)); SINK_PORT=$((SINK_PORT + 600))
    BASE="http://127.0.0.1:$APP_PORT"
    PIDS=(); WORK=""; APP_PID=""
    trap 'for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done; [ -n "$WORK" ] && rm -rf "$WORK"' EXIT
    start_instance >/dev/null || { echo "the escalation stage could not start its instance"; exit 1; }
    QA_JF_PORT="$JF_PORT" node "$QA/checks/escalation.mjs"; rc=$?
    node "$QA/checks/key-makers.mjs" || rc=1
    aftermath || rc=1
    exit $rc
  )
}

# The live channel on an instance of its own: it counts what finstats asks the pretend Jellyfin and Sonarr/Radarr,
# so nothing else may be talking to them, and it waits out the downloads queue's own 20-s clock. +800.
live_alone() {
  (
    APP_PORT=$((APP_PORT + 800)); JF_PORT=$((JF_PORT + 800)); ARR_PORT=$((ARR_PORT + 800)); SINK_PORT=$((SINK_PORT + 800))
    BASE="http://127.0.0.1:$APP_PORT"
    PIDS=(); WORK=""; APP_PID=""
    trap 'for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done; [ -n "$WORK" ] && rm -rf "$WORK"' EXIT
    export FINSTATS_TRUST_PROXY=127.0.0.5   # one address the checks can speak from as a proxy; every other peer is nobody's
    start_instance >/dev/null || { echo "the live channel stage could not start its instance"; exit 1; }
    QA_JF_PORT="$JF_PORT" node "$QA/checks/live.mjs"; rc=$?
    aftermath || rc=1
    exit $rc
  )
}

# The MCP server on an instance of its own: every tool is called, the ones that change something too. +900.
mcp_alone() {
  (
    APP_PORT=$((APP_PORT + 900)); JF_PORT=$((JF_PORT + 900)); ARR_PORT=$((ARR_PORT + 900)); SINK_PORT=$((SINK_PORT + 900))
    BASE="http://127.0.0.1:$APP_PORT"
    PIDS=(); WORK=""; APP_PID=""
    trap 'for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done; [ -n "$WORK" ] && rm -rf "$WORK"' EXIT
    start_instance >/dev/null || { echo "the MCP stage could not start its instance"; exit 1; }
    node "$QA/checks/mcp.mjs"; rc=$?
    aftermath || rc=1
    exit $rc
  )
}

STARTED=0
WANT_SHOWCASE=0; WANT_SEED=0
for s in "${STAGES[@]}"; do
  # A history of its own, up to yesterday: the checks' ends on a fixed day, and the charts of the last months stood half empty.
  [ "$s" = screenshots ] && { WANT_SHOWCASE=1; SEED="$SEED-showcase"; SEED_TODAY=$(date -d yesterday +%F); export SEED_TODAY NO_FACES=1; }
  case "$s" in static|socket|firstrun|cli|badjellyfin|upgrade|finui|finmotion|i18n|pure) ;; *) WANT_SEED=1 ;; esac
done
# Built once, before anything forks: every stage then tests the same binary with the same tools,
# and every stage that copies the seed copies the same, finished one.
bold "Building finstats and the QA tools"
build_ui && build_harness && build_finstats && build_tools || exit 1
# Coverage runs the other stages itself, on their own ports, so it is never one stage among others.
if [[ " ${STAGES[*]} " == *" coverage "* ]]; then
  [ ${#STAGES[@]} -eq 1 ] || { echo "coverage runs alone: qa/run.sh coverage"; exit 2; }
  bold "== coverage"; bash "$QA/checks/coverage.sh"; exit $?
fi
if [ "$WANT_SEED" = 1 ]; then ensure_seed || { echo "the demo data could not be generated"; exit 1; }; fi
for s in "${STAGES[@]}"; do
  case "$s" in
    static) own "static" bash "$QA/checks/static.sh" "$ROOT" ;;
    firstrun) own "first run" bash "$QA/checks/firstrun.sh" ;;
    cli) own "command line" bash "$QA/checks/cli.sh" ;;
    geo) own "geolocation" bash "$QA/checks/geo.sh" ;;
    badjellyfin) own "bad data from Jellyfin" bash "$QA/checks/badjellyfin.sh" ;;
    upgrade) own "update from a published release" bash "$QA/checks/upgrade.sh" ;;
    # The longest stage, because a minute of paused silence is a real minute.
    socket) own "live transport" bash "$QA/checks/socket.sh" ;;
    # Its own image tag, container and volume, and the longest thing in the suite whenever a source
    # file changed (it rebuilds the binary inside the image).
    # After everything with a browser in it: a container that starts or stops changes the network, and Chromium drops every
    # request under way (net::ERR_NETWORK_CHANGED), 127.0.0.1 included: pages that failed at random, a different one each run.
    docker) WANT_DOCKER=1 ;;
    torture)
      # Its own ports and its own copies of the seed, but about three minutes of 120,000-play imports, kills and
      # restarts: run beside the api and browser stages it starved them into timeouts that are not theirs. So it
      # waits for them (below, after the loop) and runs alongside only the socket and image stages.
      WANT_TORTURE=1 ;;
    soak)
      # Measures one finstats's own CPU and memory over minutes, and drives a browser of its own: after the api and
      # browser stages for the same reason as the torture stage, and after it, so the two never share the machine.
      WANT_SOAK=1 ;;
    browser)
      # Its own instances (four, see browser_alone), so it can run alongside everything else.
      own "browser" browser_alone ;;
    # FinUI's repository beside finstats: its checks and tests, that finstats ships its files, its gallery and FinUI create,
    # served as static files on a port of its own. No finstats instance.
    # The published demo (the `demo` branch), served from a copy of it on 8396-8397: its welcome keeps to its own site.
    demo) own "demo" bash -c 'd="$(mktemp -d)"; trap "rm -rf \"$d\"" EXIT; git -C "$1" archive demo | tar -x -C "$d" && node "$2/checks/demo.mjs" "$d"' _ "$ROOT" "$QA" ;;
    finui) own "FinUI" node "$QA/checks/finui.mjs" ;;
    # FinMotion's repository beside finstats: its check, its tests (qa/finmotion), and that finstats wears its files.
    finmotion) own "FinMotion" node "$QA/checks/finmotion.mjs" ;;
    live) own "live channel" live_alone ;;
    mcp) own "MCP server" mcp_alone ;;
    # The rules of ui/src/lib/i18n.tsx (choosing a language, plurals, placeholders) against the catalogues on disk. No instance.
    i18n) own "languages" node "$QA/checks/i18n.mjs" ;;
    # The UI's other rules that are nothing but rules (the clock of what is playing, the charts' way between ranges). No instance.
    pure) own "UI rules" node "$QA/checks/pure.mjs" ;;
    api)
      alongside "privilege escalation" escalation_alone
      if [ "$STARTED" = 0 ]; then start_instance || { FAILED+=("start instance"); break; }; STARTED=1; fi
      stage "api" node "$QA/checks/api.mjs"
      stage "after the api checks" aftermath ;;
    escalation)
      if [ "$STARTED" = 0 ]; then start_instance || { FAILED+=("start instance"); break; }; STARTED=1; fi
      stage "privilege escalation" node "$QA/checks/escalation.mjs"
      stage "who may make which API key" node "$QA/checks/key-makers.mjs"
      stage "after the escalation checks" aftermath ;;
    screenshots)
      if [ "$STARTED" = 0 ]; then start_instance || { FAILED+=("start instance"); break; }; STARTED=1; fi
      sleep 7   # let the collector see the two running streams and group them
      SHOTS_OUT="${SHOTS_OUT:-$ROOT/../docs/docs/assets/screenshots}" stage "screenshots" node "$QA/checks/screenshots.mjs" ;;
    parity)  # the finui rebuild's screenshots: QA_PARITY_SET=baseline once, then every run compares with it
      if [ "$STARTED" = 0 ]; then start_instance || { FAILED+=("start instance"); break; }; STARTED=1; fi
      stage "parity screenshots" node "$QA/checks/parity.mjs"
      [ "${QA_PARITY_SET:-current}" = current ] && stage "parity against the baseline" python3 "$QA/tool/parity-diff.py" ;;
    serve)  # a throwaway instance to poke at by hand; Ctrl+C removes it
      start_instance || exit 1
      bold "Running at $BASE (mock Jellyfin on :$JF_PORT)"
      echo "  admin:      curl -b finstats_session=$ADMIN_TOKEN $BASE/api/auth/me"
      echo "  non-admin:  curl -b finstats_session=$USER_TOKEN $BASE/api/auth/me"
      echo "  data dir:   $QA_DATA"
      [ -n "${QA_SERVE_ENV:-}" ] && printf 'export BASE=%s ADMIN_TOKEN=%s USER_TOKEN=%s ADMIN_ID=%s USER_ID=%s QA_DB=%s QA_DATA=%s SINK_BASE=%s\n' "$BASE" "$ADMIN_TOKEN" "$USER_TOKEN" "$ADMIN_ID" "$USER_ID" "$QA_DB" "$QA_DATA" "$SINK_BASE" > "$QA_SERVE_ENV"
      wait "$APP_PID" ;;
    *) echo "unknown stage: $s"; FAILED+=("$s") ;;
  esac
done

# The live transport, the longest, is joined last, so the endurance stages can wait for everything else and still overlap it.
join_bg_except_long() { local keep=() n; for n in "${BG_NAMES[@]}"; do [ "$n" != "live transport" ] && keep+=("$n"); done; [ ${#keep[@]} -gt 0 ] && join_bg "${keep[@]}"; }
join_bg_except_long
[ "${WANT_DOCKER:-0}" = 1 ] && stage "docker image" bash "$QA/checks/docker.sh" "$ROOT"
if [ "${WANT_TORTURE:-0}" = 1 ]; then
  if ensure_seed; then stage "database torture" bash "$QA/checks/torture.sh"; else FAILED+=("demo data"); fi
fi
if [ "${WANT_SOAK:-0}" = 1 ]; then
  if ensure_seed; then stage "soak" bash "$QA/checks/soak.sh"; else FAILED+=("demo data"); fi
fi
join_bg

bold "Summary"
if [ ${#FAILED[@]} -eq 0 ]; then printf '\033[32mAll stages passed.\033[0m\n'; exit 0; fi
printf '\033[31mFailed: %s\033[0m\n' "${FAILED[*]}"; exit 1
