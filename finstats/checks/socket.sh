#!/usr/bin/env bash
# The live transport, against a pretend Jellyfin that can misbehave on purpose.
#
# The collector is where all history comes from and a play that is never seen cannot be
# backfilled, so every scenario here asks the same question: were the plays recorded anyway?
# Each scenario is its own temp data directory, its own pair of processes and its own pair of
# ports; nothing touches ./data.
#
# They are independent, so they run several at a time (QA_JOBS, default 8) and their output is
# printed whole, in the order they are written here. Two rules keep this quick and still honest:
#
#   * Wait for the thing, not for a duration. `awaits` / `await_log` / `await_plays` poll ten times
#     a second until what is expected is true, so a settle costs what it actually takes (usually
#     well under a second) and still fails loudly if it never happens.
#   * A sleep is only for *measuring a window*, where the point is that nothing happened. Those
#     stay, as short as still catches the bug they are about, and they are what the wall time is.
set -uo pipefail

ROOT="${QA_ROOT:-$(builtin cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"   # through the qa link: no path with /.. after it
QA_TOOLS="${QA_TOOLS:-$ROOT/qa/tool/target/release}"   # the suite's Rust tools: qa-mock, qa-check
BIN="${QA_BIN:-$ROOT/target/release/finstats}"
BASE_APP="${QA_SOCK_APP_PORT:-8291}"
BASE_JF="${QA_SOCK_JF_PORT:-8292}"
JOBS="${QA_JOBS:-8}"
OUT="$(mktemp -d)"

[ -x "$BIN" ] || { echo "build first: cargo build --release"; exit 1; }

# ---------------------------------------------------------------- inside one scenario
# PORT, JF and WORK belong to the scenario; every helper below reads them from its own subshell.
SPIDS=()
scleanup() { for p in "${SPIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done; [ -n "${WORK:-}" ] && rm -rf "$WORK"; }

ok()   { printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad()  { printf '  \033[31m✗\033[0m %s\n      %s\n' "$1" "${2:-}"; }
plays() { sqlite3 "$WORK/data/finstats.db" "SELECT COUNT(*) FROM playbacks WHERE source = 'live';"; }
asked() { curl -sf "http://127.0.0.1:$JF/qa/asked" | sed 's/[^0-9]//g'; }
pushed() { curl -sf "http://127.0.0.1:$JF/qa/pushed" | sed 's/[^0-9]//g'; }
pause() { curl -sf "http://127.0.0.1:$JF/qa/pause?on=$1" >/dev/null; }
# What /api/status says about itself, next to what the pretend Jellyfin saw on the wire.
state() { curl -sf "http://127.0.0.1:$PORT/api/status"; }
field() { state | "$QA_TOOLS/qa-check" json "$1"; }
says() { # says <field> <expected> <what this proves>
  got=$(field "$1")
  [ "$got" = "$2" ] && ok "$3 ($1 = $got)" || bad "$3" "$1 = $got, expected $2"
}

# Poll until it is true, or give up: `await <seconds> <command…>`.
await() { local t=$1; shift; local end=$((SECONDS + t)); while [ $SECONDS -lt $end ]; do "$@" >/dev/null 2>&1 && return 0; sleep 0.1; done; return 1; }
is_field() { [ "$(field "$1")" = "$2" ]; }
is_plays() { [ "$(plays)" -ge "$1" ]; }
read_since() { [ $(( $(asked) - $1 )) -ge "$2" ]; }
awaits() { await "${4:-20}" is_field "$1" "$2"; says "$1" "$2" "$3"; }   # awaits <field> <value> <what it proves> [timeout]
await_log() { await "${2:-20}" grep -q "$1" "$WORK/finstats.log"; }
await_plays() { await "${2:-20}" is_plays "$1"; }
sleep_s() { sleep "$1"; }
# The pretend Jellyfin names everybody and everything by its own ids, on the socket as when asked. However a play reached
# finstats, it is kept under ids with their server in front (2.5.0): `kept_ids <what it proves>` holds every live play to it.
kept_ids() {
  local n off
  n=$(sqlite3 "$WORK/data/finstats.db" "SELECT COUNT(*) FROM playbacks WHERE source = 'live'")
  off=$(sqlite3 "$WORK/data/finstats.db" "SELECT COUNT(*) || ' such as ' || COALESCE(MAX(user_id || ' ' || item_id || ' ' || COALESCE(series_id, '-')), '') FROM playbacks WHERE source = 'live'
    AND NOT (user_id GLOB '1:[0-9a-f]*' AND LENGTH(user_id) = 34 AND item_id GLOB '1:[0-9a-f]*' AND LENGTH(item_id) = 34 AND (series_id IS NULL OR series_id = '' OR (series_id GLOB '1:[0-9a-f]*' AND LENGTH(series_id) = 34))
             AND (library_id IS NULL OR library_id = '' OR library_id GLOB '1:?*') AND (season_id IS NULL OR season_id = '' OR season_id GLOB '1:?*'))")
  [ "$n" -ge 2 ] && [ "${off%% *}" = 0 ] && ok "$1 ($n plays)" || bad "$1" "$n plays, of which not so: $off"
}

# One pretend Jellyfin and one finstats. The database is created and migrated by any CLI command,
# so the settings row is in place before finstats ever starts: one start per scenario, and a log
# that begins with it.
start() { # env assignments are passed in as NAME=VALUE arguments
  WORK="$(mktemp -d)"; mkdir -p "$WORK/data"
  FINSTATS_DATA_DIR="$WORK/data" "$BIN" relink >/dev/null 2>&1 || { echo "  the database could not be created"; return 1; }
  sqlite3 "$WORK/data/finstats.db" "INSERT INTO settings(key, value) VALUES ('settings', '{\"public_ip_lookup\": false}')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value;" || return 1
  env "$@" PORT="$JF" "$QA_TOOLS/qa-mock" jellyfin >"$WORK/mock.log" 2>&1 & SPIDS+=($!)
  await 10 curl -sf "http://127.0.0.1:$JF/System/Info/Public" || { echo "  the pretend Jellyfin did not start"; return 1; }
  # FIN_ENV: assignments for finstats itself (RUST_LOG, to read what it only says at debug).
  env ${FIN_ENV:-} FINSTATS_DATA_DIR="$WORK/data" JELLYFIN_URL="http://127.0.0.1:$JF" JELLYFIN_API_KEY=qa-key FINSTATS_BIND="127.0.0.1:$PORT" \
    "$BIN" >"$WORK/finstats.log" 2>&1 & SPIDS+=($!)
  await 15 curl -sf "http://127.0.0.1:$PORT/api/status" || { echo "  finstats did not start:"; tail -5 "$WORK/finstats.log"; return 1; }
}

# ---------------------------------------------------------------- it subscribes, whatever it starts into
# 1.4.7: the subscription follows what is *playing*, never the collector's own mode. 1.4.6 tied it to
# the mode, and since reaching that mode needs the list a subscription brings, the fallback latched on
# for good: connected, never subscribed, polling for ever. Every starting condition is checked here.

# Nothing loaded anywhere, and a Jellyfin that answers the subscription with nothing at all, measured
# twice against the owner's server. The connection is healthy, so the subscription is believed: one
# catch-up read says where we are, and that is idle_socket, not five minutes of fallback polling.
sc_trusted_subscription() {
  start IDLE=1 SUBSCRIBE_MUTE=1 || return 1
  awaits session_mode idle_socket "a subscription with nothing to push still reaches idle"
  says socket_subscribed True "on a subscription that was believed rather than proved"
  await_log "trusting the subscription" 5 && ok "and the log says it was trusted, not proved" \
    || bad "the log says it was trusted" "$(tail -3 "$WORK/finstats.log")"
  a=$(asked); sleep_s 12; b=$(asked)     # 30-second fallback polling would show up here twice over
  [ $((b - a)) -eq 0 ] && ok "with no 30-second polling behind it (0 reads in 12 s)" \
    || bad "with no 30-second polling behind it" "$((b - a)) reads of /Sessions in 12 s"
}

# Nothing loaded anywhere. The real Jellyfin answers the subscription with the empty list at once, and
# that is the proof: nothing is asked for afterwards.
sc_idle_start() {
  start IDLE=1 || return 1
  await_log "no active sessions → idle on the socket" && ok "and says which of the four things it is doing" \
    || bad "and says which of the four things it is doing" "$(tail -3 "$WORK/finstats.log")"
  a=$(asked); sleep_s 12; b=$(asked)     # the old fallback polled every 5 s: twice over
  [ $((b - a)) -eq 0 ] && ok "starting with nothing loaded ends up on the socket (0 reads in 12 s)" \
    || bad "starting with nothing loaded ends up on the socket" "$((b - a)) reads of /Sessions in 12 s; 1.4.6 polled for ever here"
}

# Lists keep coming while a play is polled for (2.5.0: subscriptions nobody had ended, after hours of quiet). Each cuts a wait
# short, the limit on /Sessions then leaves gaps, and the lists that queued up in one were believed one by one after the end:
# the owner's play "started" and "stopped" nine times over.
sc_old_lists_are_old() {
  start IDLE=1 SOCKET_LEFTOVER=4 || return 1
  await_log "idle on the socket" 15
  curl -sf "http://127.0.0.1:$JF/qa/idle?on=0" >/dev/null
  await_plays 2 10
  sleep 75    # over the minute the limit counts in
  curl -sf "http://127.0.0.1:$JF/qa/idle?on=1" >/dev/null
  sleep 45
  local began ended; began=$(grep -c ' started ' "$WORK/finstats.log"); ended=$(grep -c ' stopped ' "$WORK/finstats.log")
  [ "$began" = 2 ] && [ "$ended" = 2 ] && ok "two plays are said to start once and to stop once each, whatever was still on its way" \
    || bad "two plays are said to start once and to stop once each" "started $began times, stopped $ended"
  [ "$(plays)" = 2 ] && ok "and they are two plays" || bad "and they are two plays" "$(plays)"
}

# A server that does not answer the subscription. It happened once against a real Jellyfin and the
# cause was never established, which is the point: silence is never a verdict. Keep the connection,
# keep asking meanwhile, and let the first real push settle it.
sc_unanswered_then_pushed() {
  start IDLE=1 SUBSCRIBE_MUTE=1 || return 1
  await_log "trusting the subscription" && ok "an unanswered subscription is trusted, not written off" \
    || bad "an unanswered subscription is trusted" "$(tail -3 "$WORK/finstats.log")"
  grep -q "does not push what is playing" "$WORK/finstats.log" && bad "it wrote the server off" "$(grep -m1 'does not push' "$WORK/finstats.log")" \
    || ok "and the server was not written off for it"
  b=$(asked)
  curl -sf "http://127.0.0.1:$JF/qa/idle?on=0" >/dev/null     # somebody starts something
  await 8 read_since "$b" 2
  c=$(asked)
  [ $((c - b)) -ge 2 ] && ok "a play starting is pushed and picked up at once ($((c - b)) reads after)" \
    || bad "a play starting is pushed and picked up at once" "only $((c - b)) reads in the seconds after something started"
  await_log "Jellyfin pushes sessions" 5 && ok "and the first real push is what proves the socket" \
    || bad "and the first real push is what proves the socket" "$(tail -3 "$WORK/finstats.log")"
  await_plays 2 10
  [ "$(plays)" -ge 2 ] && ok "the play it announced was recorded ($(plays))" || bad "the play it announced was recorded" "$(plays) plays"
}

# Something playing from the first moment: that is a poll from the first pass, not a socket to wait for.
sc_playing_start() {
  start || return 1
  awaits session_mode playing_poll "starting while something plays polls from the first pass"
  a=$(asked); sleep_s 5; b=$(asked)
  [ $((b - a)) -ge 3 ] && ok "and it really asks, about once a second ($((b - a)) reads in 5 s)" \
    || bad "starting while something plays polls" "only $((b - a)) reads of /Sessions in 5 s"
}

# ---------------------------------------------------------------- told that it started, then asked about
# 1.4.4: the socket says *that* something is playing; the detail of a play still comes from asking, so
# a push is expected to be followed by reads rather than to replace them.
sc_pushed_then_asked() {
  start || return 1
  await_plays 2 10
  n=$(plays)
  [ "$n" -ge 2 ] && ok "a pushed session list is recorded like any other ($n plays)" || bad "a pushed session list is recorded like any other" "$n plays"
  kept_ids "under ids that carry their server, as finstats keeps them"
  # A socket subscribes the moment it connects (nothing is known to be playing yet) and unsubscribes
  # on the pass that sees the play. The window starts when that has reached the wire, not before.
  await 10 is_field socket_subscribed False
  sleep_s 1                                     # and any frame already in flight has landed
  a=$(asked); p=$(pushed)
  sleep_s 6
  b=$(asked); q=$(pushed)
  [ $((b - a)) -ge 4 ] && ok "while something plays finstats asks, which is where the pauses and skips come from ($((b - a)) reads in 6 s)" \
    || bad "while something plays finstats asks" "only $((b - a)) reads of /Sessions in 6 s with two sessions playing"
  # 1.4.5: and it is asked for once, not twice. A subscription left running would push the same list
  # every 1.5 s alongside the polling: the same thing twice, and the pushed copy is not compressed.
  [ $((q - p)) -eq 0 ] && ok "and Jellyfin is told to stop pushing while it does (0 pushes in those 6 s)" \
    || bad "and Jellyfin is told to stop pushing while it does" "$((q - p)) session lists pushed in 6 s while finstats was already polling"
  grep -q "does not push" "$WORK/finstats.log" && bad "the socket was taken for a server that does not speak it" "$(grep -m1 'does not push' "$WORK/finstats.log")" \
    || ok "the socket stayed up"
}

# ---------------------------------------------------------------- nothing playing: nothing is asked
# Two bugs at once. 1.4.0 read the silence of an idle Jellyfin as death, dropped the socket every 15 s
# and polled throughout; and before 1.4.4 an idle server was polled anyway. Nothing is playing here, so
# the correct number of requests is zero, for as long as you care to watch.
sc_idle_is_never_asked() {
  start IDLE=1 || return 1
  awaits session_mode idle_socket "an idle server settles on the socket"
  a=$(asked)
  sleep_s 16                       # the old watchdog dropped the socket every 15 s: this outlives one
  b=$(asked)
  [ $((b - a)) -eq 0 ] && ok "an idle server is not asked at all (0 reads of /Sessions in 16 s)" \
    || bad "an idle server is not asked at all" "$((b - a)) reads of /Sessions in 16 s with nothing playing"
  grep -q "no longer pushing" "$WORK/finstats.log" \
    && bad "the socket did not flap" "$(grep -m1 'no longer pushing' "$WORK/finstats.log")" \
    || ok "the socket did not flap"
  [ "$(grep -c 'is pushing what is playing' "$WORK/finstats.log")" -le 1 ] && ok "it connected once and stayed" \
    || bad "it connected once and stayed" "$(grep -c 'is pushing what is playing' "$WORK/finstats.log") reconnections"
}

# ---------------------------------------------------------------- everything paused: the socket takes over
# 1.4.6. A paused play changes nothing, so a second-by-second poll asks the same question 3,600 times
# an hour. Jellyfin has nothing to push about it either, so the socket carries it for almost nothing
# until somebody starts again, which it does push.
sc_paused_handover() {
  start || return 1
  awaits session_mode playing_poll "something playing, and polling for it"
  pause 1
  awaits session_mode paused_socket "three readings of all-paused, then the hand-over"
  a=$(asked); p=$(pushed)
  sleep_s 12
  b=$(asked); q=$(pushed)
  [ $((b - a)) -le 1 ] && ok "while everything is paused finstats stops asking ($((b - a)) reads in 12 s; polling would be 12)" \
    || bad "while everything is paused finstats stops asking" "$((b - a)) reads of /Sessions in 12 s with everything paused"
  [ $((q - p)) -le 1 ] && ok "and a paused session gives the socket nothing to push ($((q - p)) pushes in 12 s)" \
    || bad "and a paused session gives the socket nothing to push" "$((q - p)) pushes in 12 s"
  grep -q "all sessions paused" "$WORK/finstats.log" && ok "the hand-over is in the log" \
    || bad "the hand-over is in the log" "$(tail -3 "$WORK/finstats.log")"
  pause 0
  await 8 read_since "$b" 2
  c=$(asked)
  [ $((c - b)) -ge 2 ] && ok "and starting again is noticed at once ($((c - b)) reads after resuming)" \
    || bad "and starting again is noticed at once" "only $((c - b)) reads of /Sessions after resuming"
  await_log "resumed → polling again" 5 && ok "the resume is in the log, with who" \
    || bad "the resume is in the log" "$(tail -3 "$WORK/finstats.log")"
}

# ---------------------------------------------------------------- and the pushes come back afterwards
# The subscription is not given up for good: when the last play ends, listening must resume, or a
# server that goes quiet after one evening would never be heard from again.
sc_pushes_come_back() {
  start SESSIONS_END_MS=4000 || return 1
  awaits session_mode idle_socket "when the last play ends finstats goes back to listening"
  a=$(asked); p=$(pushed)
  sleep_s 8
  b=$(asked); q=$(pushed)
  [ $((b - a)) -le 1 ] && ok "and asks for nothing once it has ($((b - a)) reads in 8 s)" \
    || bad "and asks for nothing once it has" "$((b - a)) reads of /Sessions in 8 s after everything stopped"
  [ "$(grep -c 'stopped' "$WORK/finstats.log")" -ge 1 ] && ok "and the plays were ended properly" \
    || bad "and the plays were ended properly" "$(tail -3 "$WORK/finstats.log")"
}

# ---------------------------------------------------------------- a pause is a pause, never a fault
# 1.4.10. Three things measured on the wire against 1.4.9: the three seconds of pause debounce read as
# "fallback"; for about a second we were subscribed *and* polling; and with a client that keeps talking
# while paused, the safety read never fell at all.
sc_pause_is_never_a_fault() {
  start PAUSED_CHATTY=1 || return 1
  awaits session_mode playing_poll "something playing, and polling for it"
  await 10 is_field socket_subscribed False     # the play has reached the wire; now nothing should move
  # One line per sample (mode, subscribed, beat) so the three can be read against each other. Watching
  # the log for the self-check is not enough: the 1.4.9 blip lasted about a second, and a complaint is
  # only made about a disagreement that outlives two.
  sample() { state | "$QA_TOOLS/qa-check" json session_mode socket_subscribed poll_interval_s; }
  ( for _ in $(seq 1 26); do sample; sleep 0.35; done ) >"$WORK/watch.txt" &
  watcher=$!
  sleep_s 1; pause 1; sleep_s 8
  kill "$watcher" 2>/dev/null
  grep -q fallback "$WORK/watch.txt" && bad "a pause is never a fault" "$(sort -u "$WORK/watch.txt" | tr '\n' ' ')" \
    || ok "pausing goes straight from playing_poll to paused_socket, never through fallback"
  grep -q paused_socket "$WORK/watch.txt" && ok "and it does get there" || bad "and it does get there" "$(sort -u "$WORK/watch.txt" | tr '\n' ' ')"
  both=$(awk '$2 == "True" && $3 != "None"' "$WORK/watch.txt" | head -1)
  [ -z "$both" ] && ok "and never subscribed and polling at the same moment" \
    || bad "never subscribed and polling at once" "saw: $both"
  [ "$(wc -l <"$WORK/watch.txt")" -ge 18 ] && ok "watched closely enough to have caught it ($(wc -l <"$WORK/watch.txt") samples)" \
    || bad "watched closely enough" "only $(wc -l <"$WORK/watch.txt") samples"
  # A chatty paused client pushes every 1.5 s; the net must still fall, on the clock rather than on silence.
  a=$(asked); p=$(pushed); sleep_s 12; b=$(asked); q=$(pushed)
  [ $((q - p)) -ge 5 ] && ok "the pushes really are flowing while paused ($((q - p)) in 12 s)" \
    || bad "the pushes really are flowing while paused" "only $((q - p)) pushes"
  [ $((b - a)) -le 1 ] && ok "and they do not turn into polling ($((b - a)) reads in those 12 s)" \
    || bad "and they do not turn into polling" "$((b - a)) reads of /Sessions in 12 s"
}

# ---------------------------------------------------------------- what it says it is doing is what it does
# 1.4.9. Every claim on /api/status is checked against what the pretend Jellyfin actually saw: the
# subscription frames it received, and the spacing of the reads it answered.
sc_status_matches_the_wire() {
  start || return 1                     # something playing from the first moment
  awaits session_mode playing_poll "while something plays it says so"
  awaits socket_subscribed False "and the subscription really is off, as the wire shows" 10
  says poll_interval_s 1 "and the beat it names is the one it is asking at"
  p=$(pushed); sleep_s 3; q=$(pushed)
  [ $((q - p)) -eq 0 ] && ok "no session lists arrived while it said it was unsubscribed" \
    || bad "no session lists arrived while it said it was unsubscribed" "$((q - p)) pushes"
  before=$(field mode_since)

  pause 1
  awaits session_mode paused_socket "everything paused hands over, and it says so"
  says socket_subscribed True "and the subscription is back on"
  says poll_interval_s None "with nothing being asked for"
  a=$(asked); sleep_s 8; b=$(asked)
  [ $((b - a)) -eq 0 ] && ok "which is true: not one read in 8 s" || bad "it said it was not polling" "$((b - a)) reads in 8 s"
  [ "$(field mode_since)" != "$before" ] && ok "and the moment of the change is recorded" \
    || bad "the moment of the change is recorded" "mode_since did not move from $before"

  pause 0
  awaits session_mode playing_poll "a resume takes it back within a couple of seconds" 10
  says socket_subscribed False "with the subscription off again"

  curl -sf "http://127.0.0.1:$JF/qa/idle?on=1" >/dev/null
  awaits session_mode idle_socket "and when everything stops it is simply idle" 15
  says socket_connected True "on a connection that never went anywhere"
  says poll_interval_s None "asking for nothing at all"
  state | grep -qiE "alex|maria|jonas|Low Orbit|UserName|NowPlaying" \
    && bad "the status keeps people's names and titles out of it" "$(state)" \
    || ok "the status keeps people's names and titles out of it"
  grep -q "disagrees with itself" "$WORK/finstats.log" \
    && bad "the state machine agreed with itself throughout" "$(grep -m1 'disagrees with itself' "$WORK/finstats.log")" \
    || ok "the state machine agreed with itself throughout"
}

# ---------------------------------------------------------------- 1.4.11: a pause is not a burst
# The storm. Pausing after more than a minute of watching made 1.4.10 ask for the session list as fast
# as it could be asked: ~400 times a second, 2,625 reads in eight seconds, until a push happened to
# arrive and stop it. The clock behind the one safety read was measured from the last *push*, and the
# subscription is off for the whole of a play, so the minute of silence was already over the moment
# anybody paused; the read it called for reset nothing either.
#
# The minute-scale proof of that is in Rust now, on a fake clock, through the very objects the loop
# uses: `three_minutes_of_playing_then_a_pause_is_almost_no_reads_at_all` in `collector.rs` walks
# seven simulated minutes in microseconds, and reintroducing the bug makes it fail with a read a
# second. A read also cannot happen without re-arming its clock any more: `Net::take_read` is the
# one door and it does both. So what is left here is what only the shipped binary can show: that it
# is wired to those, on a real socket, with the real gate. Seconds, not two minutes.
sc_pause_is_not_a_burst() {
  start || return 1
  awaits session_mode playing_poll "something playing, and polling for it"
  sleep_s 8                        # a play worth pausing out of, and every second of it a read
  a=$(asked); pause 1
  sleep_s 12                       # three readings of debounce, then the socket has it
  b=$(asked)
  [ $((b - a)) -le 6 ] && ok "pausing sets off no burst ($((b - a)) reads in the 12 s after; 1.4.10 made thousands)" \
    || bad "pausing sets off no burst" "$((b - a)) reads of /Sessions in the 12 s after the pause"
  says session_mode paused_socket "and it is listening, as it says"
  n=$(field sessions_requests_last_min)
  [ "$n" -le 25 ] && ok "and it counts what it actually asked for (sessions_requests_last_min = $n)" \
    || bad "and it counts what it actually asked for" "sessions_requests_last_min = $n after a short play"
  # The limiter may legitimately refuse one read at the moment the socket connects during a play:
  # the beat, the socket's one consistency read and the pass the first push wakes all land together,
  # and the third is delayed by a fraction of a second. What must never happen is meeting it while
  # listening: that is a mode that is supposed to be asking for nothing.
  grep "rate limit hit" "$WORK/finstats.log" | grep -qE "idle_socket|paused_socket" \
    && bad "the limiter was never met while listening" "$(grep -m1 'rate limit hit' "$WORK/finstats.log")" \
    || ok "the limiter was never met while listening"
  grep -q "asking anyway" "$WORK/finstats.log" && bad "it did not catch itself asking while listening" "$(grep -m1 'asking anyway' "$WORK/finstats.log")" \
    || ok "and it did not catch itself asking while listening"
  pause 0
  awaits session_mode playing_poll "and a resume takes it straight back" 10
}

# ---------------------------------------------------------------- 1.4.12: a transcode says so once
# A play that starts as a Transcode and settles back to direct play, with Jellyfin keeping the
# TranscodingInfo attached, the shape that had 1.4.11 writing one `transcode` event per poll for the
# rest of the play, every one of them reading "DirectPlay: <the reasons>". The Activity page filled
# with a line a second. The play is still a transcode in the statistics; it is simply said once.
sc_transcode_says_so_once() {
  events() { sqlite3 "$WORK/data/finstats.db" "SELECT COUNT(*) FROM playback_events WHERE kind = 'transcode';"; }
  start TRANSCODE_SETTLES=3000 || return 1
  sleep_s 14                       # eleven seconds of polling after it settles: eleven chances to repeat
  n=$(events)
  [ "$n" -le 1 ] && ok "a play that settles back to direct play says so once at most ($n transcode events in 14 s)" \
    || bad "a play that settles back to direct play says so once at most" "$n transcode events; 1.4.11 wrote one per second"
  sqlite3 "$WORK/data/finstats.db" "SELECT COUNT(*) FROM playbacks WHERE play_method = 'Transcode';" | grep -qv '^0$' \
    && ok "and it is still counted as a transcode" || bad "and it is still counted as a transcode" "no row kept play_method = Transcode"
  sqlite3 "$WORK/data/finstats.db" "SELECT IFNULL(detail,'') FROM playback_events WHERE kind = 'transcode';" | grep -q "DirectPlay" \
    && bad "no event contradicts itself" "$(sqlite3 "$WORK/data/finstats.db" "SELECT detail FROM playback_events WHERE kind='transcode';" | head -2)" \
    || ok "and no event says \"Transcoding\" over a detail that reads DirectPlay"
}

# ---------------------------------------------------------------- a camelCase server
sc_camelcase_server() {
  start SOCKET_CAMEL=1 || return 1
  await_plays 2 12
  n=$(plays)
  [ "$n" -ge 2 ] && ok "a server that pushes camelCase still produces plays ($n)" \
    || bad "a server that pushes camelCase still produces plays" "$n plays; the re-casing in socket.rs is what this catches"
  kept_ids "and its ids are kept with their server like any other server's"
}

# ---------------------------------------------------------------- no /socket at all (an older server)
sc_no_socket_at_all() {
  start SOCKET_OFF=1 || return 1
  await_plays 2 12
  n=$(plays)
  [ "$n" -ge 2 ] && ok "a server without /socket is polled as before ($n plays)" || bad "a server without /socket is polled as before" "$n plays"
  kept_ids "and what it answers when asked is kept under ids with their server"
  await 10 read_since 0 5
  a=$(asked)
  [ "$a" -ge 5 ] && ok "and it really is polling ($a reads)" || bad "and it really is polling" "only $a reads of /Sessions"
}

# ---------------------------------------------------------------- a socket that speaks and then dies
sc_socket_dies_mid_play() {
  start SOCKET_DIE_MS=2500 || return 1
  await_log "checking on a timer again" 20 && ok "the fall-back is written in the log, once" \
    || bad "the fall-back is written in the log" "$(tail -3 "$WORK/finstats.log")"
  await_plays 2 12
  n=$(plays); a=$(asked)
  [ "$n" -ge 2 ] && ok "a socket that dies mid-play loses nothing ($n plays)" || bad "a socket that dies mid-play loses nothing" "$n plays"
  [ "$a" -ge 2 ] && ok "and polling takes over ($a reads after the socket died)" || bad "and polling takes over" "only $a reads of /Sessions"
}

# ---------------------------------------------------------------- a socket that accepts and says nothing
sc_socket_says_nothing() {
  start SOCKET_SILENT=1 || return 1
  await_plays 2 16
  n=$(plays)
  [ "$n" -ge 2 ] && ok "a socket that never pushes anything does not stop the plays ($n)" \
    || bad "a socket that never pushes anything does not stop the plays" "$n plays; polling should have carried on throughout"
}

# ---------------------------------------------------------------- a socket that contradicts /Sessions
# The one real disproof there is: what Jellyfin pushes is not the same shape as what it answers when asked. Here,
# sessions without the MediaStreams a timeline is read from. Nothing pushed may become a row, the socket is given up
# for the probe interval, and polling carries every play.
sc_socket_lies() {
  start SOCKET_LIE=1 || return 1
  await_log "consistency check mismatch" 20 && ok "a pushed list that contradicts /Sessions is caught" \
    || bad "a pushed list that contradicts /Sessions is caught" "$(tail -3 "$WORK/finstats.log")"
  await_log "fallback polling, re-probing in 300s" 5 && ok "and the socket is set aside until the next probe, not retried at once" \
    || bad "and the socket is set aside until the next probe" "$(grep -i socket "$WORK/finstats.log" | tail -3)"
  awaits socket_connected False "nothing stays connected to a socket that was shown to be wrong" 10
  await_plays 2 12
  n=$(plays); blind=$(sqlite3 "$WORK/data/finstats.db" "SELECT COUNT(*) FROM playbacks WHERE video_codec IS NULL")
  [ "$n" -ge 2 ] && ok "polling records every play ($n)" || bad "polling records every play" "$n plays"
  [ "$blind" = 0 ] && ok "and every one knows its file: nothing the socket said became a row" || bad "and nothing the socket said became a row" "$blind plays without the streams /Sessions gives"
}

# ---------------------------------------------------------------- a socket closed politely
# A Jellyfin that restarts says goodbye with a Close frame rather than cutting the line: the same outcome as a cut,
# said in its own words, and the next connection is tried.
sc_socket_closed_politely() {
  start SOCKET_CLOSE_MS=2500 || return 1
  await_log "Jellyfin closed the connection" 20 && ok "a Close frame is read as the end it is" \
    || bad "a Close frame is read as the end it is" "$(grep -i "socket\|pushing" "$WORK/finstats.log" | tail -3)"
  await_plays 2 12
  n=$(plays)
  [ "$n" -ge 2 ] && ok "and no play is lost to it ($n)" || bad "and no play is lost to it" "$n plays"
  grep -q "panicked" "$WORK/finstats.log" && bad "nothing panics" "$(grep -m1 panicked "$WORK/finstats.log")" || ok "nothing panics"
}

# ---------------------------------------------------------------- a session list that is not one
sc_socket_garbles() {
  FIN_ENV="RUST_LOG=finstats=debug" start SOCKET_GARBLE=1 || return 1
  await_log "a session list that could not be read" 20 && ok "a list that is not a list ends the connection, and says why" \
    || bad "a list that is not a list ends the connection, and says why" "$(grep -i socket "$WORK/finstats.log" | tail -3)"
  await_plays 2 12
  n=$(plays)
  [ "$n" -ge 2 ] && ok "and polling carries the plays ($n)" || bad "and polling carries the plays" "$n plays"
  grep -q "panicked" "$WORK/finstats.log" && bad "nothing panics" "$(grep -m1 panicked "$WORK/finstats.log")" || ok "nothing panics"
}

# ---------------------------------------------------------------- Jellyfin itself goes away, and comes back
# Not the socket: the whole server, mid-play, as a restart or a crash takes it. Said once, and when it is back the
# plays that were running carry on in the rows they had, not ended by an outage and not started a second time.
sc_jellyfin_goes_away() {
  start || return 1
  await_plays 2 12
  local before; before=$(plays)
  kill "${SPIDS[0]}" 2>/dev/null; wait "${SPIDS[0]}" 2>/dev/null
  await_log "cannot read sessions from Jellyfin" 20 && ok "Jellyfin going away is noticed and said" \
    || bad "Jellyfin going away is noticed and said" "$(tail -3 "$WORK/finstats.log")"
  [ "$(grep -c "cannot read sessions from Jellyfin" "$WORK/finstats.log")" -le 2 ] && ok "and not once a second while it is away" \
    || bad "and not once a second while it is away" "$(grep -c "cannot read sessions from Jellyfin" "$WORK/finstats.log") lines"
  awaits socket_connected False "nothing claims a connection to a server that is not there" 15
  # Signing in is checked against Jellyfin: with Jellyfin away, it says so, rather than that the password was wrong.
  said=$(curl -s -w ' %{http_code}' -X POST -H "Origin: http://127.0.0.1:$PORT" -H 'Content-Type: application/json' -d '{"username":"alex","password":"qa-correct-horse"}' "http://127.0.0.1:$PORT/api/auth/login")
  case "$said" in *"Could not reach Jellyfin to check your sign-in"*" 502") ok "signing in while it is away says Jellyfin cannot be reached (502)" ;;
    *) bad "signing in while it is away says Jellyfin cannot be reached" "$said" ;; esac
  env PORT="$JF" "$QA_TOOLS/qa-mock" jellyfin >>"$WORK/mock.log" 2>&1 & SPIDS+=($!)
  await_log "connection to Jellyfin restored" 30 && ok "its coming back is said too" || bad "its coming back is said too" "$(tail -3 "$WORK/finstats.log")"
  sleep_s 3
  n=$(plays); open=$(sqlite3 "$WORK/data/finstats.db" "SELECT COUNT(*) FROM playbacks WHERE source = 'live' AND active = 1")
  [ "$n" = "$before" ] && ok "the plays carry on in the rows they had ($n)" || bad "the plays carry on in the rows they had" "$before plays before the outage, $n after"
  [ "$open" -ge 2 ] && ok "and are still playing" || bad "and are still playing" "$open open"
}

# ---------------------------------------------------------------- somebody signs in
# Jellyfin ends every session of a device when one of its tokens is signed out, and finstats signs a sign-in's own out at
# once. Under one device id each sign-in cut the socket: seen on a real server, half a minute on the timer every time.
sc_sign_in_leaves_the_socket() {
  start || return 1
  await_plays 2 12; awaits socket_connected True "the socket is up before anybody signs in"
  for who in alex alex; do
    said=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Origin: http://127.0.0.1:$PORT" -H 'Content-Type: application/json' -d "{\"username\":\"$who\",\"password\":\"qa-correct-horse\"}" "http://127.0.0.1:$PORT/api/auth/login")
    [ "$said" = 200 ] || bad "$who signs in" "$said"
  done
  local out; out() { [ "$(curl -sf "http://127.0.0.1:$JF/qa/logins" | "$QA_TOOLS/qa-check" json loggedOut | grep -oE '[0-9a-f]{32}' | wc -l)" -ge 2 ]; }
  await 10 out && ok "both sign-ins were signed out again in Jellyfin" || bad "both sign-ins were signed out again in Jellyfin" "$(curl -sf "http://127.0.0.1:$JF/qa/logins")"
  sleep_s 2
  grep -q "no longer pushing" "$WORK/finstats.log" && bad "and the socket never noticed" "$(grep -m1 "no longer pushing" "$WORK/finstats.log")" || ok "and the socket never noticed"
  says socket_connected True "it is still connected"
}

# ---------------------------------------------------------------- the runner
# Started longest first, so the pool is never left waiting on the slow one at the end.
STARTS=(
  sc_idle_is_never_asked sc_pause_is_not_a_burst sc_socket_says_nothing sc_transcode_says_so_once
  sc_pause_is_never_a_fault sc_status_matches_the_wire sc_trusted_subscription sc_idle_start
  sc_paused_handover sc_pushes_come_back sc_unanswered_then_pushed sc_pushed_then_asked
  sc_playing_start sc_camelcase_server sc_no_socket_at_all sc_socket_dies_mid_play
  sc_socket_lies sc_socket_closed_politely sc_socket_garbles sc_jellyfin_goes_away sc_sign_in_leaves_the_socket sc_old_lists_are_old
)
# Printed in this order, whatever order they finish in, so the output reads the same every time.
ORDER=(
  sc_trusted_subscription sc_idle_start sc_unanswered_then_pushed sc_playing_start sc_pushed_then_asked
  sc_idle_is_never_asked sc_paused_handover sc_pushes_come_back sc_pause_is_never_a_fault
  sc_status_matches_the_wire sc_pause_is_not_a_burst sc_transcode_says_so_once sc_camelcase_server
  sc_no_socket_at_all sc_socket_dies_mid_play sc_socket_says_nothing
  sc_socket_lies sc_socket_closed_politely sc_socket_garbles sc_jellyfin_goes_away sc_sign_in_leaves_the_socket sc_old_lists_are_old
)

KIDS=()
cleanup() { for p in "${KIDS[@]:-}"; do kill "$p" 2>/dev/null; done; wait 2>/dev/null; rm -rf "$OUT"; }
trap cleanup EXIT INT TERM

i=0
for fn in "${STARTS[@]}"; do
  [ -n "${QA_ONLY:-}" ] && [[ "$fn" != *"$QA_ONLY"* ]] && { i=$((i + 1)); continue; }
  while [ "$(jobs -rp | wc -l)" -ge "$JOBS" ]; do wait -n 2>/dev/null || sleep 0.2; done
  (
    PORT=$((BASE_APP + 2 * i)); JF=$((BASE_JF + 2 * i)); WORK=""
    trap scleanup EXIT INT TERM
    printf '\033[1m%s\033[0m\n' "$(echo "${fn#sc_}" | tr '_' ' ')"
    "$fn" || echo "  ✗ the scenario could not run"
  ) >"$OUT/$fn.log" 2>&1 &
  KIDS+=($!)
  i=$((i + 1))
done
wait

for fn in "${ORDER[@]}"; do [ -f "$OUT/$fn.log" ] && { echo; cat "$OUT/$fn.log"; }; done
PASS=$(cat "$OUT"/*.log | grep -c '✓')
FAIL=$(cat "$OUT"/*.log | grep -c '✗')
printf '\n  %d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
