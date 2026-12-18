#!/usr/bin/env bash
# Wrong data from Jellyfin must never bork the install. finstats syncs a stocked library, Jellyfin then
# misbehaves the way a breaking upgrade would (empty response, changed shape, hostile field types), and
# finstats must (a) keep the data it already has, (b) halt cleanly with a reason so the operator sees it,
# and (c) let a genuine emptying through when told to. Its own data dir, its own ports, its own mock.
set -uo pipefail

ROOT="${QA_ROOT:-$(builtin cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"   # through the qa link: no path with /.. after it
QA_TOOLS="${QA_TOOLS:-$ROOT/qa/tool/target/release}"   # the suite's Rust tools: qa-mock, qa-check
BIN="${QA_BIN:-$ROOT/target/release/finstats}"
PORT="${QA_BAD_APP_PORT:-8891}"
JF="${QA_BAD_JF_PORT:-8892}"
fail=0
PIDS=(); WORK=""
cleanup() { for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done; [ -n "$WORK" ] && rm -rf "$WORK"; }
trap cleanup EXIT
ok()  { printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad() { printf '  \033[31m✗\033[0m %s\n      %s\n' "$1" "${2:-}"; fail=1; }
API="http://127.0.0.1:$PORT"; JFB="http://127.0.0.1:$JF"
db() { sqlite3 "$WORK/data/finstats.db" "$1"; }
items_live() { db "SELECT COUNT(*) FROM items WHERE removed = 0"; }
items_removed() { db "SELECT COUNT(*) FROM items WHERE removed = 1"; }
mode() { curl -sf "$JFB/qa/$1?mode=$2" >/dev/null; }
sha() { printf %s "$1" | sha256sum | cut -d' ' -f1; }
alive() { kill -0 "$1" 2>/dev/null; }

[ -x "$BIN" ] || { echo "build first: cargo build --release"; exit 1; }
WORK="$(mktemp -d)"; mkdir -p "$WORK/data"
LIB_ITEMS=400 PORT="$JF" "$QA_TOOLS/qa-mock" jellyfin-breakable >"$WORK/mock.log" 2>&1 & PIDS+=($!)
for _ in $(seq 1 100); do curl -sf "$JFB/System/Info/Public" >/dev/null && break; sleep 0.05; done

# Skip the wizard with env, and pre-seed the admin user + a session so the sync can be triggered on demand.
# As finstats keeps the pretend Jellyfin's administrator: with the server's number in front (2.5.0).
ADMIN=1:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb; TOKEN="qa-bad-$RANDOM$RANDOM"; now=$(date +%s)
FINSTATS_DATA_DIR="$WORK/data" "$BIN" relink >/dev/null 2>&1 || true   # creates+migrates the DB
db "INSERT INTO users(id,name,is_admin,updated_at) VALUES ('$ADMIN','admin',1,$now) ON CONFLICT(id) DO UPDATE SET is_admin=1;"
db "INSERT OR REPLACE INTO sessions(token_hash,user_id,user_name,is_admin,created_at,expires_at) VALUES ('$(sha "$TOKEN")','$ADMIN','admin',1,$now,$((now+86400)));"

start_finstats() { # extra env...
  env "$@" FINSTATS_DATA_DIR="$WORK/data" JELLYFIN_URL="$JFB" JELLYFIN_API_KEY=qa-key FINSTATS_BIND="127.0.0.1:$PORT" TZ=Europe/London \
    "$BIN" >"$WORK/finstats.log" 2>&1 & APP=$!; PIDS+=($APP)
  for _ in $(seq 1 100); do curl -sf "$API/api/status" >/dev/null && return 0; alive "$APP" || return 1; sleep 0.1; done; return 1
}
sync_libraries() { curl -sf -X POST -H "Origin: $API" -b "finstats_session=$TOKEN" "$API/api/tasks/sync_libraries/run" >/dev/null; }
await_task() { # id
  for _ in $(seq 1 200); do
    local st; st=$(curl -sf -b "finstats_session=$TOKEN" "$API/api/tasks" | "$QA_TOOLS/qa-check" task "$1" | cut -d" " -f1)
    [ "$st" = ok ] || [ "$st" = error ] && { echo "$st"; return; }; sleep 0.1
  done; echo timeout
}
await_exit() { for _ in $(seq 1 150); do alive "$1" || return 0; sleep 0.1; done; return 1; }
await_live() { for _ in $(seq 1 100); do [ "$(items_live)" = "$1" ] && return 0; sleep 0.1; done; return 1; }

echo "A stocked library syncs normally"
mode items normal
start_finstats || { bad "finstats did not start"; tail -20 "$WORK/finstats.log"; exit 1; }
st=$(await_task sync_libraries); [ "$st" = ok ] || sync_libraries && st=$(await_task sync_libraries)
[ "$(items_live)" -ge 380 ] && ok "the library read in ($(items_live) items)" || bad "the library did not sync" "live=$(items_live) task=$st"
BASELINE=$(items_live)

echo "Jellyfin goes empty: finstats must keep the data and halt"
mode items empty
sync_libraries
if await_exit "$APP"; then ok "finstats stopped rather than carrying on with a broken read"; else bad "finstats kept running on an empty read"; fi
wait "$APP" 2>/dev/null; code=$?
[ "$code" = 70 ] && ok "…with the fail-closed exit code (70)" || bad "exit code was $code, expected 70"
grep -q "Refusing to mark" "$WORK/finstats.log" && ok "…and said why in the log" || bad "no halt reason in the log" "$(tail -3 "$WORK/finstats.log")"
[ "$(items_live)" = "$BASELINE" ] && ok "…and every item is still there ($(items_live), none removed)" || bad "the library was wiped anyway" "live=$(items_live) removed=$(items_removed)"

echo "It comes back up cleanly once Jellyfin is itself again"
mode items normal
start_finstats && ok "finstats starts again and serves" || bad "finstats did not restart"
[ "$(items_live)" -ge 380 ] && ok "…with the library intact" || bad "the library is missing after restart" "live=$(items_live)"
kill "$APP" 2>/dev/null; wait "$APP" 2>/dev/null

echo "An ordinary shrink is applied, not treated as a fault (the 1.6.1 crash-loop regression)"
# A real install losing most of a small library (37 clips down to 3 as their files go) must be normal
# churn, not a halt. The mock's shrink mode returns 3 of 400; the guard only fires on a *clearly*
# broken read (a sizeable library read empty, or a four-figure gutting), so this applies and stays up.
mode items normal
start_finstats || bad "restart failed before the shrink case"
sync_libraries; await_task sync_libraries >/dev/null; await_live 400 >/dev/null || true
sleep 1.2                                   # db::now() is whole seconds; a real shrink is a sync later
mode items shrink
sync_libraries; st=$(await_task sync_libraries)
if [ "$st" = ok ] && alive "$APP"; then ok "an ordinary shrink applies without halting (task=$st, finstats up)"; else bad "an ordinary shrink was treated as a fault" "task=$st alive=$(alive "$APP" && echo yes || echo no)"; fi
if await_live 3; then ok "…and the library now holds what Jellyfin returned (3)"; else bad "the shrink was not applied" "live=$(items_live)"; fi
# Re-stock before the phases below, which need a full library to trigger the guard.
mode items normal; sync_libraries; await_task sync_libraries >/dev/null; await_live 400 >/dev/null || true
kill "$APP" 2>/dev/null; wait "$APP" 2>/dev/null

echo "Titles an import planted in a library already read neither halt the next read nor show as there"
# The guard compared what a read saw with every title held, imported ones too: a Jellystat file of invented titles twenty
# times the library's size made every read refuse and halt, at every start, blaming Jellyfin (fifth pass #2).
LIB=$(db "SELECT library_id FROM items WHERE removed = 0 AND updated_at > 0 GROUP BY library_id ORDER BY COUNT(*) DESC LIMIT 1")
{ echo '{"type":"table","table":"jf_library_items"}'
  for i in $(seq 1 9000); do printf '{"type":"row","data":{"Id":"planted-%s","ParentId":"%s","Type":"Movie","Name":"Elephants Dream"}}\n' "$i" "${LIB#*:}"; done   # a tracker's file names the library as Jellyfin does
} > "$WORK/planted.jsonl"
FINSTATS_DATA_DIR="$WORK/data" "$BIN" import-jellystat "$WORK/planted.jsonl" >/dev/null 2>&1 || bad "the import of planted titles failed"
[ "$(db "SELECT COUNT(*) FROM items WHERE id LIKE '1:planted%'")" = 9000 ] || bad "the planted titles did not come in" "$(db "SELECT COUNT(*) FROM items WHERE id LIKE '1:planted%'") of 9000"
[ "$(db "SELECT COUNT(*) FROM items WHERE id LIKE '1:planted%' AND removed = 0")" = 0 ] && ok "planted titles come in as gone" \
  || bad "planted titles show as there" "$(db "SELECT COUNT(*) FROM items WHERE id LIKE '1:planted%' AND removed = 0") live"
mode items normal
start_finstats || bad "finstats did not start after the planted import"
sleep 1.2; sync_libraries; st=$(await_task sync_libraries)
if [ "$st" = ok ] && alive "$APP"; then ok "…and the next library read applies without halting (task=$st)"; else bad "planted titles halted the library read" "task=$st alive=$(alive "$APP" && echo yes || echo no) $(grep -o 'halting.*' "$WORK/finstats.log" | head -1)"; fi
kill "$APP" 2>/dev/null; wait "$APP" 2>/dev/null

echo "A changed response shape or hostile field types is survived, not a panic"
for m in garbage wrongtypes; do
  mode items "$m"
  start_finstats || { bad "finstats did not start for mode=$m"; continue; }
  sync_libraries; st=$(await_task sync_libraries)
  # garbage (empty-shaped) halts like empty; wrongtypes parses but must never panic or wipe.
  if [ "$m" = wrongtypes ]; then
    grep -qE 'panic|panicked' "$WORK/finstats.log" && bad "mode=$m panicked" "$(grep -i panic "$WORK/finstats.log" | head -2)" || ok "mode=$m did not panic (task=$st)"
    [ "$(items_live)" -ge 1 ] && ok "…and the library is not wiped by hostile field types" || bad "mode=$m wiped the library"
    kill "$APP" 2>/dev/null; wait "$APP" 2>/dev/null
  else
    await_exit "$APP" && ok "mode=$m is refused and halts, not a crash" || { bad "mode=$m did not halt"; kill "$APP" 2>/dev/null; }
    wait "$APP" 2>/dev/null
    grep -qE 'panicked' "$WORK/finstats.log" && bad "mode=$m panicked" || true
  fi
done

echo "A genuine emptying is allowed through with the override"
# Start from a known-full baseline (earlier phases churned the modes), then empty with the override on.
mode items normal
start_finstats FINSTATS_ALLOW_LIBRARY_SHRINK=1 || bad "finstats did not start with the override"
sync_libraries; await_task sync_libraries >/dev/null; await_live 400 >/dev/null || true
# db::now() is whole seconds and the removal skips rows touched this same second; a real break always
# comes a sync later. One second's gap makes the override's removal deterministic.
sleep 1.2
mode items empty
sync_libraries; st=$(await_task sync_libraries)
if [ "$st" = ok ] && alive "$APP"; then ok "with FINSTATS_ALLOW_LIBRARY_SHRINK=1 the removal applies and finstats stays up (task=$st)"; else bad "the override did not let the shrink through" "task=$st alive=$(alive "$APP" && echo yes || echo no)"; fi
if await_live 0; then ok "…and the now-empty library is reflected (0 live, $(items_removed) removed)"; else bad "the override did not remove the items" "live=$(items_live)"; fi
kill "$APP" 2>/dev/null; wait "$APP" 2>/dev/null

echo "The libraries list going empty is guarded the same way"
mode items normal; curl -sf "$JFB/qa/folders?mode=normal" >/dev/null
start_finstats || bad "restart failed"
sync_libraries; await_task sync_libraries >/dev/null
# re-stock removed items first
[ "$(db "SELECT COUNT(*) FROM libraries WHERE removed=0")" -ge 1 ] && ok "a library is present again" || bad "no library after re-sync"
curl -sf "$JFB/qa/folders?mode=empty" >/dev/null
sync_libraries
await_exit "$APP" && ok "an empty VirtualFolders halts rather than removing every library" || bad "empty folders did not halt"
wait "$APP" 2>/dev/null
[ "$(db "SELECT COUNT(*) FROM libraries WHERE removed=0")" -ge 1 ] && ok "…and the libraries are still there" || bad "the libraries were wiped"

echo "The users list going empty is guarded the same way"
# sync_users has the same guard as the library read and no stage had ever set it off: a /Users that comes back empty must
# not mark every person removed (their sessions end with them), it must halt and say why.
curl -sf "$JFB/qa/folders?mode=normal" >/dev/null; mode users normal
start_finstats || bad "restart failed"
users_live() { db "SELECT COUNT(*) FROM users WHERE removed = 0"; }
curl -sf -X POST -H "Origin: $API" -b "finstats_session=$TOKEN" "$API/api/tasks/sync_users/run" >/dev/null; await_task sync_users >/dev/null
before=$(users_live)
[ "$before" -ge 1 ] && ok "the users are read ($before)" || bad "the users were not read" "$before"
mode users empty
curl -sf -X POST -H "Origin: $API" -b "finstats_session=$TOKEN" "$API/api/tasks/sync_users/run" >/dev/null
if await_exit "$APP"; then wait "$APP"; rc=$?; ok "an empty /Users halts rather than removing everybody"; else rc=running; bad "an empty /Users did not halt"; fi
[ "$rc" = 70 ] && ok "…with the halt's own exit code (70)" || bad "…with the halt's own exit code" "exit $rc"
[ "$(users_live)" = "$before" ] && ok "…and nobody was marked removed" || bad "people were marked removed" "$(users_live) of $before left"
grep -qE "Jellyfin returned 0 users? where FinStats knows $before" "$WORK/finstats.log" && ok "…and it says how many it saw against how many it knows" \
  || bad "…and it says why" "$(grep -i "user" "$WORK/finstats.log" | tail -2)"
mode users normal

echo "A person's flags read empty: kept, and the job fails without stopping FinStats"
# The flags are read again in full from Jellyfin each time, so a refused read costs one run of them. Halting for it stopped
# FinStats whenever somebody's access was narrowed to libraries they never watched, an everyday change in Jellyfin.
start_finstats || bad "restart failed"
flags() { db "SELECT COUNT(*) FROM user_items WHERE user_id = '$ADMIN'"; }
mode userdata normal
curl -sf -X POST -H "Origin: $API" -b "finstats_session=$TOKEN" "$API/api/tasks/sync_userdata/run" >/dev/null; await_task sync_userdata >/dev/null
before=$(flags)
mode userdata empty
curl -sf -X POST -H "Origin: $API" -b "finstats_session=$TOKEN" "$API/api/tasks/sync_userdata/run" >/dev/null
st=$(await_task sync_userdata)
[ "$before" -ge 200 ] && [ "$(flags)" = "$before" ] && ok "an empty read of $before flags keeps them" || bad "an empty read of the flags keeps them" "$(flags) of $before left"
sleep 1; alive "$APP" && ok "…and FinStats keeps running" || bad "…and FinStats keeps running" "it stopped: $(tail -2 "$WORK/finstats.log")"
[ "$st" = error ] && ok "…while the job says it failed" || bad "…while the job says it failed" "task=$st"
mode userdata normal
kill "$APP" 2>/dev/null; wait "$APP" 2>/dev/null

echo "A library read that falls due while Jellyfin is scanning waits for the scan to end"
# Reading the library halfway through Jellyfin's own scan reads half a library. The read a trigger sets off then waits,
# and runs the moment the scan is over. A daily trigger for the coming minute makes one fall due during a scan.
start_finstats || bad "restart failed"
await_task sync_libraries >/dev/null
put_triggers() { curl -sf -X PUT -H "Origin: $API" -H 'Content-Type: application/json' -b "finstats_session=$TOKEN" -d "$1" "$API/api/tasks/sync_libraries/triggers" >/dev/null; }
reads() { curl -sf "$JFB/qa/state" | "$QA_TOOLS/qa-check" json itemReads; }
curl -sf "$JFB/qa/scan?on=1" >/dev/null
# finstats runs on London time here, and so is the trigger.
at=$(( (10#$(TZ=Europe/London date +%H) * 60 + 10#$(TZ=Europe/London date +%M) + 1) % 1440 ))
trigger="{\"triggers\": [{\"type\": \"daily\", \"at_min\": $at}]}"
put_triggers "$trigger" || bad "the trigger was not saved"
sleep $(( 62 - 10#$(date +%S) ))   # into the minute the trigger names
before=$(reads); put_triggers "$trigger"   # saving wakes the scheduler, which then looks at that minute
for _ in $(seq 1 100); do grep -q "the library read waits for Jellyfin's library scan to finish" "$WORK/finstats.log" && break; sleep 0.1; done
grep -q "the library read waits for Jellyfin's library scan to finish" "$WORK/finstats.log" && ok "a read due during the scan waits for it, and says so" \
  || bad "a read due during the scan waits for it" "$(grep -i "scan\|library" "$WORK/finstats.log" | tail -3)"
sleep 1; [ "$(reads)" = "$before" ] && ok "…and nothing is read meanwhile" || bad "…and nothing is read meanwhile" "$before reads before, $(reads) after"
curl -sf "$JFB/qa/scan?on=0" >/dev/null
put_triggers "$trigger"
for _ in $(seq 1 100); do grep -q "Jellyfin's library scan is over; reading the library" "$WORK/finstats.log" && break; sleep 0.1; done
grep -q "Jellyfin's library scan is over; reading the library" "$WORK/finstats.log" && ok "the scan over, the library is read at once" || bad "the scan over, the library is read at once" "$(tail -3 "$WORK/finstats.log")"
for _ in $(seq 1 100); do [ "$(reads)" -gt "$before" ] && break; sleep 0.1; done
[ "$(reads)" -gt "$before" ] && ok "…and it really is read ($before → $(reads) reads of /Items)" || bad "…and it really is read" "$(reads) reads"
curl -sf -X DELETE -H "Origin: $API" -b "finstats_session=$TOKEN" "$API/api/tasks/sync_libraries/triggers" >/dev/null
kill "$APP" 2>/dev/null; wait "$APP" 2>/dev/null

echo "A television library (a few shows, thousands of episodes) reads without being mistaken for a wipe"
# The guard compares what the read saw against what finstats holds. The library read also makes a
# second, smaller pass for cast and crew of films and shows *only*, so on a real television library
# those two counts are wildly apart (223 shows against 16,744 items, on the install this came from).
# Counting the wrong pass makes every such library look gutted and halts the install on every read.
# Its own mock, data dir and ports: this needs a four-figure library, while the shrink case above
# needs a small one.
TVJF=$((JF + 10)); TVPORT=$((PORT + 10)); TVWORK="$WORK/tv"; mkdir -p "$TVWORK/data"
TVJFB="http://127.0.0.1:$TVJF"; TVAPI="http://127.0.0.1:$TVPORT"
LIB_ITEMS=1500 LIB_SHAPE=tv PORT="$TVJF" "$QA_TOOLS/qa-mock" jellyfin-breakable >"$TVWORK/mock.log" 2>&1 & PIDS+=($!)
for _ in $(seq 1 100); do curl -sf "$TVJFB/System/Info/Public" >/dev/null && break; sleep 0.05; done
env FINSTATS_DATA_DIR="$TVWORK/data" JELLYFIN_URL="$TVJFB" JELLYFIN_API_KEY=qa-key FINSTATS_BIND="127.0.0.1:$TVPORT" TZ=Europe/London \
  "$BIN" >"$TVWORK/finstats.log" 2>&1 & TVAPP=$!; PIDS+=($TVAPP)
tvup=0; for _ in $(seq 1 150); do curl -sf "$TVAPI/api/status" >/dev/null && { tvup=1; break; }; alive "$TVAPP" || break; sleep 0.1; done
if [ "$tvup" = 1 ]; then
  tvlive=0
  for _ in $(seq 1 300); do tvlive=$(sqlite3 "$TVWORK/data/finstats.db" "SELECT COUNT(*) FROM items WHERE removed = 0" 2>/dev/null || echo 0); [ "$tvlive" -ge 1500 ] && break; alive "$TVAPP" || break; sleep 0.1; done
  if alive "$TVAPP"; then ok "finstats is still up after reading it"; else bad "reading a television library halted finstats" "$(grep -m1 'Refusing to mark' "$TVWORK/finstats.log" || tail -3 "$TVWORK/finstats.log")"; fi
  [ "$tvlive" -ge 1500 ] && ok "…and all 1,500 items are there ($tvlive)" || bad "the television library did not read in" "live=$tvlive"
  grep -q "Refusing to mark" "$TVWORK/finstats.log" && bad "the guard fired on a library that read in completely" "$(grep -m1 'Refusing to mark' "$TVWORK/finstats.log")" || ok "…and the guard did not mistake it for a gutted library"
else
  bad "finstats never came up against a television library" "$(tail -3 "$TVWORK/finstats.log")"
fi
kill "$TVAPP" 2>/dev/null; wait "$TVAPP" 2>/dev/null

echo "A title deleted while the library is being read costs no other title its place"
# Jellyfin pages by position. A title deleted from earlier in the order while the read is between pages (a Radarr upgrade
# replacing a file) moves every later one up by one, so the one at the next page's edge is never returned. Read as gone,
# it left every page and, being an orphan, could have its plays moved onto another copy of itself.
SJF=$((JF + 20)); SPORT=$((PORT + 20)); SWORK="$WORK/shift"; mkdir -p "$SWORK/data"
SJFB="http://127.0.0.1:$SJF"; SAPI="http://127.0.0.1:$SPORT"; STOKEN="qa-shift-$RANDOM$RANDOM"
LIB_ITEMS=700 PORT="$SJF" "$QA_TOOLS/qa-mock" jellyfin-breakable >"$SWORK/mock.log" 2>&1 & PIDS+=($!)
for _ in $(seq 1 100); do curl -sf "$SJFB/System/Info/Public" >/dev/null && break; sleep 0.05; done
sdb() { sqlite3 "$SWORK/data/finstats.db" "$1"; }
FINSTATS_DATA_DIR="$SWORK/data" "$BIN" relink >/dev/null 2>&1 || true
sdb "INSERT INTO users(id,name,is_admin,updated_at) VALUES ('$ADMIN','admin',1,$now) ON CONFLICT(id) DO UPDATE SET is_admin=1;"
sdb "INSERT OR REPLACE INTO sessions(token_hash,user_id,user_name,is_admin,created_at,expires_at) VALUES ('$(sha "$STOKEN")','$ADMIN','admin',1,$now,$((now+86400)));"
env FINSTATS_DATA_DIR="$SWORK/data" JELLYFIN_URL="$SJFB" JELLYFIN_API_KEY=qa-key FINSTATS_BIND="127.0.0.1:$SPORT" TZ=Europe/London \
  "$BIN" >"$SWORK/finstats.log" 2>&1 & SAPP=$!; PIDS+=($SAPP)
for _ in $(seq 1 150); do curl -sf "$SAPI/api/status" >/dev/null && break; sleep 0.1; done
slive() { sdb "SELECT COUNT(*) FROM items WHERE removed = 0"; }
for _ in $(seq 1 300); do [ "$(slive)" -ge 700 ] && break; sleep 0.1; done
sstate() { curl -sf -b "finstats_session=$STOKEN" "$SAPI/api/tasks" | "$QA_TOOLS/qa-check" task sync_libraries | cut -d" " -f1; }
for _ in $(seq 1 300); do [ "$(sstate)" = running ] || break; sleep 0.1; done
[ "$(slive)" -ge 700 ] && ok "the library of 700 read in, two pages of it" || bad "the library of 700 did not read in" "live=$(slive)"
sleep 1.2                                   # db::now() is whole seconds; the next read is a later one
curl -sf "$SJFB/qa/items?mode=shift" >/dev/null
curl -sf -X POST -H "Origin: $SAPI" -b "finstats_session=$STOKEN" "$SAPI/api/tasks/sync_libraries/run" >/dev/null
sleep 0.5; for _ in $(seq 1 300); do [ "$(sstate)" = running ] || break; sleep 0.1; done
# The deleted title went out on the first page, so this read saw it: nothing at all is gone as far as it can tell.
gone=$(sdb "SELECT group_concat(name, ', ') FROM items WHERE removed = 1")
[ -z "$gone" ] && ok "the title at the next page's edge, and every other one still in Jellyfin, is still there" \
  || bad "titles still in Jellyfin were marked removed" "$gone"
kill "$SAPP" 2>/dev/null; wait "$SAPP" 2>/dev/null

exit $fail
