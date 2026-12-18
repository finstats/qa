#!/usr/bin/env bash
# An update, as the person at the other end has it: data made by the finstats that is PUBLISHED (its own binary, taken out
# of the image on GitHub), opened by the one about to be. Nothing a person has may be lost or change, whatever happens
# in the middle of it, and the way back has to work.
#
#   the update itself: every play, setting, session and key as it was, the same totals, the library read again, a second
#   start that is no update · a kill -9 at many moments of it · no room on the disk · a Jellyfin that is away, or answers
#   nothing · an update in the middle of a play · the old version refusing the new data, and the copy from before it
#   working in the old one · a jump from much older releases
#
#   QA_UPGRADE_FROM="2.3.2 2.0.0"   the versions to come from: the first gets everything, the rest the jump (2.0.0 is the oldest image there is)
#                                   (default: the newest published one below this build, and some old ones)
#   QA_UPGRADE_DB=file.db           the same on a COPY of a real database, with no network at all, so that it reaches no
#                                   Jellyfin, no service and nobody's notifications. Prints counts, never names.
#   QA_UPGRADE_FROM=asis            with QA_UPGRADE_DB: the database is taken as it stands, whatever wrote it (a build of a
#                                   version never published has no image to fetch). Everything the old version's own
#                                   binary is needed for is left out, and said to be: its totals, its refusal of the new
#                                   data, its start on the copy. Only for a database the release before wrote, or an
#                                   earlier build of this one: rows are held to be what they were, and the releases
#                                   between an older database and this one change rows by rules of their own (2.4.1
#                                   takes a 1.11.0 history from 3222 plays to 3218). An older copy is given with the
#                                   release before as QA_UPGRADE_FROM, whose published binary brings it there first.
#
# Since 2.5.0 the update rewrites every id there is (each gets its server in front, `ids.rs`), which is the largest
# change an update has made to somebody's data. So "as it was" is held to that exactly: every row of every table is the
# row it was with `1:` in front of its ids and nothing else different; no id anywhere is left without its server, by a
# walk of every text column that knows nothing of finstats' own list of them; a kill at any moment leaves the database
# wholly as the old version left it or wholly updated, never between; and the update's own screen is asked what it
# says while it runs, to somebody signed in and to a stranger.
# The old binaries are kept in .cache/releases. Ports 8631-8632 (see the map at the top of run.sh).
set -uo pipefail
ROOT="$(builtin cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"; QA="$ROOT/qa"
QA_TOOLS="${QA_TOOLS:-$QA/tool/target/release}"; NEW="${QA_BIN:-$ROOT/target/release/finstats}"
APP="${QA_UPGRADE_APP_PORT:-8631}"; JF="${QA_UPGRADE_JF_PORT:-8632}"; BASE="http://127.0.0.1:$APP"; JFB="http://127.0.0.1:$JF"; IMAGE=ghcr.io/finstats/finstats
VERSION="$("$NEW" --version | cut -d' ' -f2)"

releases="$QA/.cache/releases"; mkdir -p "$releases"
old_binary() { # version → its path; the published image's own file
  local f="$releases/finstats-$1" c
  [ -x "$f" ] && "$f" --version 2>/dev/null | grep -qi "finstats $1\$" && { echo "$f"; return 0; }
  docker image inspect "$IMAGE:$1" >/dev/null 2>&1 || docker pull -q "$IMAGE:$1" >/dev/null 2>&1 || return 1
  c=$(docker create "$IMAGE:$1") && docker cp -q "$c:/usr/local/bin/finstats" "$f" >/dev/null; docker rm "$c" >/dev/null 2>&1; chmod +x "$f" 2>/dev/null; [ -x "$f" ] && echo "$f"
}
if [ -z "${QA_UPGRADE_FROM:-}" ]; then
  newest=$( { git -C "$ROOT" ls-remote --tags origin 2>/dev/null | sed -n 's|.*refs/tags/v\([0-9.]*\)$|\1|p'; echo "$VERSION"; } | sort -uV | awk -v v="$VERSION" '$0 == v { exit } { print }' | tail -2 | tac)
  # A tag is there some minutes before its image is: then the one before it.
  for v in $newest; do old_binary "$v" >/dev/null && { newest=$v; break; }; echo "finstats $v is tagged but has no image yet: coming from the one before it"; done
  # Nobody to ask: the newest one kept here.
  [ -n "$newest" ] || newest=$(for f in "$releases"/finstats-*; do echo "${f##*-}"; done | sort -V | tail -1)
  QA_UPGRADE_FROM="$newest 2.3.2 2.3.0 2.2.0 2.1.0 2.0.0"
fi
read -r FROM OLDER <<<"$QA_UPGRADE_FROM"
ASIS=; OLD=
if [ "$FROM" = asis ]; then
  [ -n "${QA_UPGRADE_DB:-}" ] || { echo "QA_UPGRADE_FROM=asis needs QA_UPGRADE_DB"; exit 1; }
  ASIS=1; OLDER=; FROM=$(sqlite3 "file:$QA_UPGRADE_DB?mode=ro" "SELECT value FROM settings WHERE key = 'app_version'" | tr -cd '0-9.')
else
  OLD=$(old_binary "$FROM") || { echo "finstats $FROM could not be fetched from $IMAGE"; exit 1; }
  for v in $OLDER; do old_binary "$v" >/dev/null || { echo "finstats $v could not be fetched from $IMAGE"; exit 1; }; done
fi

# A real database: again from the top, in a network of its own with nothing in it but itself.
if [ -n "${QA_UPGRADE_DB:-}" ] && [ -z "${QA_UPGRADE_ALONE:-}" ]; then
  export QA_UPGRADE_DB QA_UPGRADE_FROM QA_UPGRADE_ALONE=1
  exec unshare -rn bash -c 'ip link set lo up && exec bash "$0"' "${BASH_SOURCE[0]}"
fi

T="$(mktemp -d)"; FIN=""; MOCK=""; fail=0
cleanup() { [ -n "$FIN" ] && kill -9 "$FIN" 2>/dev/null; [ -n "$MOCK" ] && kill "$MOCK" 2>/dev/null; rm -rf "$T"; }
trap cleanup EXIT
ok()  { printf '  \033[32m✓\033[0m %s\n' "$*"; }
bad() { printf '  \033[31m✗\033[0m %s\n' "$1"; shift; for l in "$@"; do [ -n "$l" ] && printf '      %s\n' "$l"; done; fail=1; }
check() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "expected: $3" "got:      $2"; fi; }
section() { printf '\n%s\n' "$*"; }
q() { sqlite3 "$1/finstats.db" "$2"; }
schema() { q "$1" 'PRAGMA user_version'; }
version() { q "$1" "SELECT value FROM settings WHERE key = 'app_version'"; }
intact() { [ "$(q "$1" 'PRAGMA integrity_check; PRAGMA foreign_key_check;' 2>&1)" = ok ]; }
TOKEN="qa-upgrade-$RANDOM$RANDOM"; HASH=$(printf %s "$TOKEN" | sha256sum | cut -d' ' -f1)
api() { curl -s -m 60 -b "finstats_session=$TOKEN" -H "Origin: $BASE" "$@"; }
start() { # binary, dir, VAR=value...
  local b="$1" d="$2"; shift 2
  ( if [ -n "${LIMIT_KB:-}" ]; then trap '' XFSZ; ulimit -f "$LIMIT_KB"; fi
    exec env FINSTATS_DATA_DIR="$d" FINSTATS_BIND="127.0.0.1:$APP" TZ=Europe/Oslo "$@" "$b" ) > >(sed -u 's/\x1b\[[0-9;]*m//g' >>"$d/log") 2>&1 & FIN=$!
}
# Up is finstats itself answering: while an update runs its screen answers /api/status too, and says so. An update that
# stopped keeps its screen up and says that (CODE=stopped, the process left running for whoever asks it why).
up() { local s; s=$(curl -s -m 2 "$BASE/api/status"); case "$s" in *'"failed":true'*) return 2 ;; *'"updating":true'*|'') return 1 ;; *) return 0 ;; esac; }
boot() { start "$@"; for _ in $(seq 1 3600); do up; case $? in 0) return 0 ;; 2) CODE=stopped; return 1 ;; esac
    kill -0 "$FIN" 2>/dev/null || { wait "$FIN"; CODE=$?; FIN=""; return 1; }; sleep 0.05; done; kill9; CODE=timeout; return 1; }
kill9() { [ -n "$FIN" ] && { kill -9 "$FIN"; wait "$FIN"; } 2>/dev/null; FIN=""; sleep 0.1; }
stop()  { [ -n "$FIN" ] && { kill "$FIN"; wait "$FIN"; } 2>/dev/null; FIN=""; }
state() { api "$BASE/api/tasks" | "$QA_TOOLS/qa-check" task "$1"; }
await() { local s=; for _ in $(seq 1 "${2:-600}"); do s=$(state "$1"); case "$s" in ok*|error*) echo "${s%% *}"; return ;; esac; sleep 0.1; done; echo "timeout ($s)"; }
mock() { [ -n "$MOCK" ] && { kill "$MOCK"; wait "$MOCK"; } 2>/dev/null; MOCK=""; [ $# = 0 ] && return; env PORT="$JF" "${@:2}" "$QA_TOOLS/qa-mock" "$1" >"$T/mock.log" 2>&1 & MOCK=$!
  for _ in $(seq 1 100); do curl -sf "$JFB/System/Info/Public" >/dev/null && return 0; sleep 0.05; done; echo "the pretend Jellyfin did not start"; exit 1; }
errors() { grep -hE 'ERROR|panicked' "$1/log" | grep -v 'reach\|connect\|did not answer' | head -3; }
# What somebody has, as both versions know it: every column the old table had, of every row, in one number per table.
# Left out: a key's `scope`, which 2.5.0 writes out as permissions (what the old keys open is asked of them, below, which is a use of them), when a row was last read from Jellyfin, and what finstats keeps for itself and works out again (tasks, caches of Jellyfin's answers, findings).
MINE="playbacks playback_events users user_permissions sessions api_keys watchlist requests grabs audit notify_targets services public_profiles manual_seen home_addresses located server_events trashed_playbacks appearance health_dismissed welcomed"
# An id as it was before it carried its server: `1:` taken off wherever it stands in front of an id (32 hex digits) or
# of a stand-in for a Plex title, inside a longer string too (a restored play's import id, an alert's key, JSON). So the
# rows after the update are compared with the rows before it as rows, and the only thing let through is that `1:`.
unserver() { sed -E 's/(^|[^0-9a-zA-Z])1:([0-9a-f]{32}([^0-9a-f]|$)|plex:)/\1\2/g'; }
# Left out of a row: what the new version writes by itself once it runs (when a person was last read from Jellyfin, when a
# key was last used, what a connection to Sonarr, Radarr or Seerr last answered), which is no part of the update.
rows() { # dir, table, the database whose columns count → every row, one a line, in an order that does not depend on the ids' form
  local cols; cols=$(sqlite3 "$3" "SELECT group_concat('quote(\"' || name || '\")', '||''|''||') FROM pragma_table_info('$2') WHERE NOT ('$2' = 'users' AND name = 'updated_at' OR '$2' = 'api_keys' AND name IN ('scope', 'last_used_at', 'last_used_ip') OR '$2' = 'services' AND name IN ('last_error', 'last_ok_at', 'version') OR '$2.' || name IN (${LOOSE:-''}))"); [ -n "$cols" ] || return 0
  q "$1" "SELECT $cols FROM $2" | unserver | LC_ALL=C sort
}
sums() { # dir, the database whose columns count
  local t
  for t in $MINE; do
    [ -n "$(sqlite3 "$2" "SELECT 1 FROM pragma_table_info('$t') LIMIT 1")" ] || continue
    printf '%s %s\n' "$t" "$(rows "$1" "$t" "$2" | sha256sum | cut -c1-16) ($(q "$1" "SELECT COUNT(*) FROM $t"))"
  done
  printf 'settings %s\n' "$(q "$1" "SELECT key, value FROM settings WHERE key IN ('settings', 'jellyfin_url', 'jellyfin_api_key', 'device_id') ORDER BY key" | sha256sum | cut -c1-16)"
}
# Every text column of every table, asked whether it holds an id without its server: 32 hex digits on their own, with
# no `1:` before them. It knows nothing of finstats' own list of id columns, which is the point: a column that list
# forgot is found here. Left out are the columns whose 32 hex digits are not an id (a picture's tag, a device's own id,
# a key, a download's hash, the id Jellyfin gives itself). Prints "table.column n" for each that does.
BARE='(?<![0-9a-f:])[0-9a-f]{32}(?![0-9a-f])|(?<![0-9a-zA-Z:])plex:[0-9]'
walk() { # dir
  local t c n
  sqlite3 "$1/finstats.db" "SELECT m.name || '|' || p.name FROM sqlite_master m, pragma_table_xinfo(m.name) p WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND upper(p.type) NOT IN ('INTEGER', 'REAL', 'BOOLEAN') ORDER BY 1" | while IFS='|' read -r t c; do
    case "$t.$c" in *.image_tag|*.backdrop_tag|*.token_hash|*.token|*.device_id|*.secret|*.fingerprint|*.download_id|settings.value|servers.jellyfin_id|*.url|*.user_agent) continue ;; esac
    n=$(sqlite3 "$1/finstats.db" "SELECT \"$c\" FROM \"$t\" WHERE \"$c\" IS NOT NULL AND \"$c\" <> ''" | grep -cP "$BARE")
    [ "$n" = 0 ] || echo "$t.$c $n"
  done
}
# What a database is after an update was cut short. Each step of an update is all or nothing by itself (a version takes
# several: 2.4.1 to 2.5.0 is three), so a database may rest between two of them; what it may never be is part way into
# one. For the step that gives ids their server that means: no id has one and there is no list of servers ("old"), or
# every id has one and there is ("updated"). Anything else is "neither", which must never be seen.
shape() { # dir
  local servers; servers=$(q "$1" "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'servers'")
  if [ "$servers" = 0 ] && [ "$(q "$1" "SELECT (SELECT COUNT(*) FROM users WHERE id LIKE '1:%') + (SELECT COUNT(*) FROM playbacks WHERE user_id LIKE '1:%' OR item_id LIKE '1:%') + (SELECT COUNT(*) FROM items WHERE id LIKE '1:%')")" = 0 ]; then echo old
  elif [ "$servers" = 1 ] && [ -z "$(walk "$1")" ] && [ "$(q "$1" "SELECT COUNT(*) FROM servers")" = 1 ]; then echo updated
  else echo "neither (schema $(schema "$1"), $servers list of servers; without a server: $(walk "$1" | tr '\n' ' ' | cut -c1-300))"; fi
}
# The numbers on the pages: plays and time in all, per person and per library.
totals() { api "$BASE/api/stats/overview?days=0" | python3 -c '
import json, sys
try: d = json.load(sys.stdin)
except Exception as e: print("no answer:", e); sys.exit()
def walk(x, at=""):
    if isinstance(x, dict):
        for k in sorted(x): yield from walk(x[k], f"{at}.{k}")
    elif isinstance(x, (int, float)) and not isinstance(x, bool): yield f"{at}={round(x)}"
print(*[v for v in walk(d) if any(w in v for w in ("plays", "watch", "duration", "users"))])'; }
copies() { compgen -G "$1/pre-update-backups/finstats-$2-*.db"; }

section "Somebody's finstats $FROM"
D="$T/old"; mkdir -p "$D"; now=$(date +%s)
if [ -n "${QA_UPGRADE_DB:-}" ]; then
  sqlite3 "file:$QA_UPGRADE_DB?mode=ro" ".backup $D/finstats.db" || exit 1
  ADMIN=$(q "$D" 'SELECT id FROM users WHERE is_admin = 1 LIMIT 1')
else
  mock jellyfin-breakable LIB_ITEMS=400; ADMIN=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
  mkdir -p "$T/demo/data/cache/img"; "$QA_TOOLS/qa-seed" demo "$T/demo" >/dev/null || exit 1
  FINSTATS_DATA_DIR="$D" "$OLD" import-jellystat "$T/demo/demo-backup.jsonl" >/dev/null 2>&1 || { bad "$FROM did not import the demo history"; exit 1; }
  q "$D" "INSERT OR REPLACE INTO settings(key, value) VALUES ('jellyfin_url', '$JFB'), ('jellyfin_api_key', 'qa-key'), ('settings', '{\"allow_user_login\": true, \"public_ip_lookup\": false}');
    INSERT OR REPLACE INTO users(id, name, is_admin, updated_at) VALUES ('$ADMIN', 'admin', 1, $now);"
fi
q "$D" "INSERT OR REPLACE INTO sessions(token_hash, user_id, user_name, is_admin, created_at, expires_at) VALUES ('$HASH', '$ADMIN', 'qa', 1, $now, $((now + 86400 * 20)))"
[ -n "$ASIS" ] || boot "$OLD" "$D" || { bad "$FROM did not start on its own data" "$(tail -3 "$D/log")"; exit 1; }
if [ -z "${QA_UPGRADE_DB:-}" ]; then
  [ "$(await sync_libraries)" = ok ] || bad "$FROM did not read the library" "$(tail -3 "$D/log")"
  # What a person sets up, made through the old version's own API.
  mint() { api -X POST -H 'Content-Type: application/json' -d "$1" "$BASE/api/keys" | sed -n 's/.*"key":"\(fs_[0-9a-f]*\)".*/\1/p'; }
  FULL=$(mint '{"name":"qa","scope":"full"}'); CALENDAR=$(mint '{"name":"phone","scope":"calendar"}')
  for r in 'me/watchlist {"title":"Elephants Dream","kind":"movie"}'; do api -o /dev/null -X POST -H 'Content-Type: application/json' -d "${r#* }" "$BASE/api/${r%% *}"; done
fi
BEFORE_TOTALS=; if [ -z "$ASIS" ]; then sleep 3; BEFORE_TOTALS=$(totals); stop; else echo "  - taken as it stands: no $FROM to ask for its totals"; q "$D" 'PRAGMA wal_checkpoint(TRUNCATE)' >/dev/null; fi
P0=$(q "$D" 'SELECT COUNT(*) FROM playbacks'); L0=$(q "$D" 'SELECT COUNT(*) FROM items WHERE removed = 0'); S0=$(schema "$D")
sums "$D" "$D/finstats.db" >"$T/before"; cp "$D/finstats.db" "$T/before.db"
[ "$P0" -gt 100 ] && [ "$L0" -gt 100 ] && intact "$D" && ok "has $P0 plays and $L0 titles, database version $S0" || bad "is not worth updating: $P0 plays, $L0 titles"
fresh() { rm -rf "$1"; cp -r "$D" "$1"; : >"$1/log"; }

section "The update to $VERSION"
U="$T/up"; fresh "$U"; t0=$(date +%s%N)
if boot "$NEW" "$U"; then ok "starts and answers in $(( ($(date +%s%N) - t0) / 1000000 )) ms"; else bad "does not start (exit $CODE)" "$(tail -5 "$U/log")"; exit 1; fi
check "says its own version in the database" "$(version "$U")" "$VERSION"
kept=$(copies "$U" "$FROM"); check "copied the database first, once" "$(echo "$kept" | grep -c .)" 1
check "…as the old version left it" "$(sqlite3 "$kept" "PRAGMA integrity_check; PRAGMA user_version; SELECT COUNT(*) FROM playbacks" | tr '\n' ' ')" "ok $S0 $P0 "
check "nobody is signed out" "$(curl -s -o /dev/null -w '%{http_code}' -b "finstats_session=$TOKEN" "$BASE/api/auth/me")" 200
if [ -z "${QA_UPGRADE_DB:-}" ]; then
  check "the library is read again" "$(await sync_libraries)" ok
  check "…and has as many titles as before" "$(q "$U" 'SELECT COUNT(*) FROM items WHERE removed = 0')" "$L0"
  # A key made by the old version opens what it opened there, and no more.
  opens() { local c= p; for p in "${@:2}"; do c+="$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $1" "$BASE/api/$p") "; done; echo "$c"; }
  check "a key from $FROM that opened everything still does" "$(opens "$FULL" activity users settings audit backups calendar.ics)" "200 200 200 200 200 200 "
  check "a calendar key from $FROM opens its feed, by its address too, and nothing else" "$(opens "$CALENDAR" calendar.ics "calendar.ics?key=$CALENDAR" activity keys summary)" "200 200 403 403 403 "
fi
if [ -z "$ASIS" ]; then
  sleep 8; AFTER_TOTALS=$(totals)
  [[ "$BEFORE_TOTALS" =~ [1-9][0-9]{2} ]] || bad "$FROM said no totals to compare with" "$BEFORE_TOTALS"
  check "the same plays and hours in all ($(wc -w <<<"$BEFORE_TOTALS") numbers)" "$AFTER_TOTALS" "$BEFORE_TOTALS"
fi
for p in summary now-playing activity users libraries recap people security tasks settings services notifications me/watchlist keys requests downloads library/health stats/playback?days=0 stats/insights?days=0 stats/top?days=0 stats/heatmap?days=0 stats/groups?days=0 audit changelog; do
  [ "$p" = people ] && [ "$(printf '%s\n' 2.4.0 "$VERSION" | sort -V | head -1)" != 2.4.0 ] && continue   # the page is new in 2.4.0
  c=$(api -o /dev/null -w '%{http_code}' "$BASE/api/$p"); [ "$c" = 200 ] || bad "/api/$p answers $c after the update"
done; ok "every page's data was asked for"
stop
sums "$U" "$T/before.db" >"$T/after"
# A log may have gained a line since (what the new version did itself), and may not have lost or changed one.
for t in audit server_events; do
  gone=$(LC_ALL=C comm -23 <(rows "$D" "$t" "$T/before.db") <(rows "$U" "$t" "$T/before.db") | wc -l)
  # Of what kind, when it is the log of who did what: a kind is finstats' own word, the rest of a line is somebody's.
  [ "$gone" = 0 ] && sed -i "/^$t /d" "$T/before" "$T/after" || bad "$t lost or changed $gone lines" "$([ "$t" = audit ] && LC_ALL=C comm -23 <(rows "$D" "$t" "$T/before.db") <(rows "$U" "$t" "$T/before.db") | cut -d'|' -f3 | sort | uniq -c | tr '\n' ' ')"
  new=$(q "$U" "ATTACH '$T/before.db' AS b; SELECT (SELECT COUNT(*) FROM main.$t) - (SELECT COUNT(*) FROM b.$t)"); [ "$new" = 0 ] || ok "$t has what it had, and $new more"
done
diff "$T/before" "$T/after" >"$T/diff" && ok "every play, person, setting, session, key, request and log line is as it was, with its server in front of each id and nothing else ($(wc -l <"$T/before") tables)" || bad "something changed (table, checksum, rows)" "$(cat "$T/diff")"
left=$(walk "$U"); [ -z "$left" ] && ok "no id anywhere is left without its server (every text column of every table walked)" || bad "ids left without their server" "$left"
# What that proved, and what it could not: a table with no rows here was updated without anything in it to get wrong.
empty=$(for t in $(sqlite3 "$T/before.db" "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY 1"); do [ "$(sqlite3 "$T/before.db" "SELECT EXISTS (SELECT 1 FROM \"$t\")")" = 1 ] || printf '%s ' "$t"; done)
echo "  - tables with nothing in them in this history, so not proved by it (the unit tests and a real database are what prove them): ${empty:-none}"
check "there is one server, and it is called what Jellyfin calls it" "$(q "$U" "SELECT id || '|' || (name <> '') || '|' || sign_in || '|' || play_links FROM servers")" "1|1|1|1"
check "every play says the server it was on" "$(q "$U" 'SELECT group_concat(DISTINCT server_id) FROM playbacks')" 1
# The update takes the indexes of history away and builds them again: what is there after it is what a new install has,
# each by its name and its own words.
N="$T/new"; rm -rf "$N"; mkdir -p "$N"; FINSTATS_DATA_DIR="$N" TZ=Europe/Oslo "$NEW" relink >"$T/new.log" 2>&1
indexes() { q "$1" "SELECT name || ' ' || sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'playbacks' AND sql IS NOT NULL ORDER BY name"; }
[ "$(indexes "$N" | wc -l)" -ge 6 ] && [ "$(indexes "$U")" = "$(indexes "$N")" ] && ok "the indexes of history are the ones a new install has ($(indexes "$N" | wc -l))" || bad "the indexes of history are not a new install's" "$(diff <(indexes "$N") <(indexes "$U") | head -6)"
intact "$U" && ok "the database is sound" || bad "the database is damaged"
[ -z "$(errors "$U")" ] && ok "no errors in the log" || bad "errors in the log" "$(errors "$U")"
[ -n "${QA_UPGRADE_DB:-}" ] || check "the log says nothing of a halt" "$(grep -c 'halting\|Refusing' "$U/log")" 0
: >"$U/log"; boot "$NEW" "$U" && ok "starts again" || bad "does not start a second time" "$(tail -3 "$U/log")"; stop
check "…and that is no update: one copy still, no migration" "$(copies "$U" "$FROM" | grep -c .) $(grep -c 'applied database migration' "$U/log")" "1 0"
# What the updated database gives out, it takes back: a backup made now, restored into an empty finstats, is every
# finished play with its ids as they are kept. A rule that refused a row of a real history would show here.
B="$T/roundtrip"; rm -rf "$B"; mkdir -p "$B"
FINSTATS_DATA_DIR="$U" TZ=Europe/Oslo "$NEW" backup >"$T/backup.log" 2>&1; made=$(ls -t "$U/backups"/*.jsonl.gz 2>/dev/null | head -1)
if [ -n "$made" ] && FINSTATS_DATA_DIR="$B" TZ=Europe/Oslo "$NEW" restore "$made" >"$T/restore.log" 2>&1; then
  check "a backup made after the update restores into an empty finstats: every finished play, each id with its server" \
    "$(q "$B" 'SELECT COUNT(*) FROM playbacks') $(q "$B" "SELECT COUNT(*) FROM playbacks WHERE user_id NOT LIKE '1:%' OR server_id <> 1") [$(walk "$B")]" "$(q "$U" 'SELECT COUNT(*) FROM playbacks WHERE active = 0') 0 []"
else bad "a backup made after the update is not restored" "$(sed 's/\x1b\[[0-9;]*m//g' "$T/backup.log" "$T/restore.log" 2>/dev/null | tail -4 | cut -c1-300)"; fi

section "The way back"
if [ -z "$ASIS" ]; then
  R="$T/back"; rm -rf "$R"; cp -r "$U" "$R"; : >"$R/log"; was=$(q "$R" .dump | sha256sum)
  if boot "$OLD" "$R"; then bad "$FROM starts on $VERSION's data"; stop; else ok "$FROM refuses $VERSION's data (exit $CODE)"; fi
  check "…and leaves it as it is" "$(q "$R" .dump | sha256sum)" "$was"
  rm -f "$R"/finstats.db*; cp "$(copies "$R" "$FROM")" "$R/finstats.db"
  if boot "$OLD" "$R"; then ok "with the copy put back, $FROM starts"; sleep 2; check "…with the same plays and hours" "$(totals)" "$BEFORE_TOTALS"; stop; else bad "$FROM does not start on the copy made before the update" "$(tail -3 "$R/log")"; fi
else echo "  - taken as it stands: no $FROM to refuse the new data or to start on the copy"; fi
# The copy itself, whoever opens it: every row of it is the row the database had, ids as they were.
C="$T/copy"; rm -rf "$C"; mkdir -p "$C"; cp "$(copies "$U" "$FROM" | head -1)" "$C/finstats.db"
sums "$C" "$T/before.db" >"$T/copy-sums"; sums "$D" "$T/before.db" >"$T/orig-sums"
diff "$T/orig-sums" "$T/copy-sums" >"$T/diff" && [ "$(shape "$C" "$S0")" = old ] && ok "the copy taken before the update is the database as it was, row for row" || bad "the copy from before the update is not what the database was" "$(cat "$T/diff")" "$(shape "$C" "$S0")"

[ -n "${QA_UPGRADE_QUICK:-}" ] && exit $fail   # the update and the way back, and no more: while a check is being written

section "A long update: what its screen says while it runs, and to whom"
# The demo history is updated in a blink. Its plays copied again and again, each copy a day further back, make an
# update that lasts seconds: long enough to be asked about while it runs, and to be killed in every part of it.
grow() { # dir, how many plays to reach
  local have times cols; have=$(q "$1" 'SELECT COUNT(*) FROM playbacks WHERE active = 0'); times=$(( $2 / (have > 0 ? have : 1) )); [ "$times" -ge 1 ] || return 0
  cols=$(q "$1" "SELECT group_concat(name) FROM pragma_table_info('playbacks') WHERE name NOT IN ('id', 'group_id', 'source', 'source_id', 'started_at', 'ended_at', 'active', 'deleted_at')")
  q "$1" "PRAGMA synchronous = OFF; CREATE TEMP TABLE k AS WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < $times) SELECT n FROM c;
    INSERT INTO playbacks(source, source_id, active, started_at, ended_at, $cols)
      SELECT 'jellystat', 'jellystat:grown-' || k.n || '-' || p.id, 0, p.started_at - k.n * 86400, p.ended_at - k.n * 86400, $cols FROM playbacks p, k WHERE p.active = 0;
    PRAGMA wal_checkpoint(TRUNCATE);" >/dev/null
}
BIG0="$T/large0"; rm -rf "$BIG0"; cp -r "$D" "$BIG0"; grow "$BIG0" "${QA_UPGRADE_PLAYS:-400000}"
# Which plays are one sitting is worked out by whichever version starts on them, and no $FROM has started on these: so
# that column is compared by its own rule (a play that had a group has the same one), and every other as it stands.
LOOSE="'playbacks.group_id'"; grouped() { q "$1" "ATTACH '$T/large.db' AS b; SELECT COUNT(*) FROM b.playbacks o JOIN main.playbacks n USING (id) WHERE o.group_id IS NOT NULL AND n.group_id IS NOT o.group_id"; }
PL=$(q "$BIG0" 'SELECT COUNT(*) FROM playbacks'); cp "$BIG0/finstats.db" "$T/large.db"; sums "$BIG0" "$T/large.db" >"$T/large-before"
large() { rm -rf "$1"; cp -r "$BIG0" "$1"; : >"$1/log"; }
L="$T/large"; large "$L"; t0=$(date +%s%N); start "$NEW" "$L"
# Asked twenty times a second, by a stranger and by somebody signed in, until finstats itself answers.
: >"$T/anon.jsonl"; : >"$T/in.jsonl"; seen_page=; seen_api=; seen_asset=; retried=
for _ in $(seq 1 2400); do
  up; r=$?; [ $r = 0 ] && break; [ $r = 2 ] && break
  a=$(curl -s -m 2 "$BASE/api/update"); case "$a" in '{"'*'"state"'*) echo "$a" >>"$T/anon.jsonl" ;; esac
  i=$(curl -s -m 2 -b "finstats_session=$TOKEN" "$BASE/api/update"); case "$i" in '{"'*'"state"'*) echo "$i" >>"$T/in.jsonl" ;; esac
  if [ -z "$seen_page" ] && [ -s "$T/anon.jsonl" ]; then
    seen_page="$(curl -s -m 2 -o "$T/page.html" -w '%{http_code} %{content_type}' "$BASE/users/abc?days=0") $(grep -c 'assets/js/update.js' "$T/page.html") $(grep -c 'assets/js/main.js' "$T/page.html")"
    seen_api="$(curl -s -m 2 -o "$T/api.json" -D "$T/api.head" -w '%{http_code}' -b "finstats_session=$TOKEN" "$BASE/api/activity") $(grep -ci '^retry-after:' "$T/api.head") $(curl -s -m 2 -o /dev/null -w '%{http_code}' -X POST "$BASE/mcp")"
    seen_asset="$(curl -s -m 2 -o /dev/null -w '%{http_code}' "$BASE/assets/js/update.js") $(curl -s -m 2 -o /dev/null -w '%{http_code}' "$BASE/assets/finui.css") $(curl -s -m 2 -o /dev/null -w '%{http_code}' "$BASE/assets/update.css") $(curl -s -m 2 -o /dev/null -w '%{http_code}' "$BASE/assets/i18n/en-GB.json")"
    retried=$(curl -s -m 2 -o /dev/null -w '%{http_code}' -X POST -H "Origin: $BASE" "$BASE/api/update/retry")
  fi
  sleep 0.05
done
TU=$(( ($(date +%s%N) - t0) / 1000000 ))
if up; then ok "an update of $PL plays is done and finstats answers after $TU ms"; else bad "the update of $PL plays did not finish" "$(tail -5 "$L/log")"; fi
check "meanwhile any address was the update's page, not the app's" "$seen_page" "200 text/html; charset=utf-8 1 0"
check "…the API said it is not there yet (503, with when to ask again), to the app's own requests and to an assistant's" "$seen_api" "503 1 503"
check "…the page's own files were served" "$seen_asset" "200 200 200 200"
check "…and there was nothing to try again while it ran" "$retried" 409
python3 - "$T/anon.jsonl" "$T/in.jsonl" "$(q "$L" 'SELECT COUNT(*) FROM playbacks')" <<'PY' >"$T/screen" 2>&1
import json, sys
anon = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]; inn = [json.loads(l) for l in open(sys.argv[2]) if l.strip()]; plays = int(sys.argv[3])
ORDER = ['copy', 'server', 'plays', 'library', 'accounts', 'indexes', 'check']; RANK = {'waiting': 0, 'running': 1, 'done': 2}
wrong = []
for who, rows in (('a stranger', anon), ('somebody signed in', inn)):
    if len(rows) < 5: wrong.append(f'{who} was told only {len(rows)} times'); continue
    last = {k: 0 for k in ORDER}; share = 0.0
    for r in rows:
        if [s['key'] for s in r['steps']] != ORDER: wrong.append(f'{who}: the steps are {[s["key"] for s in r["steps"]]}'); break
        if r['state'] not in ('running', 'done'): wrong.append(f'{who}: it said {r["state"]}'); break
        if r['share'] + 1e-9 < share: wrong.append(f'{who}: the whole went back from {share} to {r["share"]}'); break
        share = r['share']
        for s in r['steps']:
            if RANK[s['state']] < last[s['key']]: wrong.append(f'{who}: {s["key"]} went back to {s["state"]}')
            last[s['key']] = RANK[s['state']]
            if not 0 <= s['fraction'] <= 1: wrong.append(f'{who}: {s["key"]} is at {s["fraction"]}')
    # A step after one still waiting is never running: they happen in order.
    for r in rows:
        states = [s['state'] for s in r['steps']]
        if any(states[i] == 'waiting' and states[i + 1] != 'waiting' for i in range(len(states) - 1)): wrong.append(f'{who}: out of order: {states}'); break
mid = [r for r in inn if r['steps'][2]['state'] == 'running' and 0 < r['steps'][2]['fraction'] < 1]
if not mid: wrong.append('the plays were never seen part way: the update is too quick here to prove anything about its screen')
elif any(r['steps'][2].get('of') != plays for r in mid): wrong.append(f'somebody signed in was not told how many plays there are: {mid[0]["steps"][2]}')
# What a stranger is told has no count in it: how far, never how much.
def keys(o):
    if isinstance(o, dict):
        for k, v in o.items(): yield k; yield from keys(v)
    elif isinstance(o, list):
        for v in o: yield from keys(v)
told = set(keys(anon)); known = {'state', 'from', 'to', 'share', 'steps', 'weights', 'started_at', 'finished_at', 'elapsed_s', 'key', 'fraction', 'seconds'}
if told - known: wrong.append(f'a stranger was told {sorted(told - known)}')
if not {'done', 'of'} <= set(keys(inn)): wrong.append('somebody signed in was told no counts')
if str(plays) in json.dumps(anon): wrong.append('a stranger was told how many plays there are')
print('\n'.join(wrong) if wrong else f'ok {len(anon)} {len(inn)} {len(mid)}')
PY
case "$(cat "$T/screen")" in ok*) read -r _ na ni nm <"$T/screen"; ok "the screen was asked $((na + ni)) times: its steps in order, never going back, the plays seen part way $nm times; a stranger is told how far and never how much" ;; *) bad "what the update's screen said" "$(head -6 "$T/screen")" ;; esac
check "…and when it is done the same address is the app again, with nothing left of the screen" "$(curl -s -m 5 "$BASE/users/abc?days=0" | grep -c 'assets/js/main.js') $(curl -s -m 5 -o /dev/null -w '%{http_code}' "$BASE/api/update")" "1 404"
check "nobody is signed out by it" "$(curl -s -o /dev/null -w '%{http_code}' -b "finstats_session=$TOKEN" "$BASE/api/auth/me")" 200
stop
check "the large history is updated whole" "$(shape "$L" "$S0") $(q "$L" 'SELECT COUNT(*) FROM playbacks')" "updated $PL"
sums "$L" "$T/large.db" >"$T/large-after"; for t in audit server_events; do sed -i "/^$t /d" "$T/large-before" "$T/large-after"; done
diff "$T/large-before" "$T/large-after" >"$T/diff" && [ "$(grouped "$L")" = 0 ] && ok "…every row of it as it was, its ids aside" || bad "the large history changed (table, checksum, rows)" "$(cat "$T/diff")"
grep -q 'update: .* plays moved to the new structure' "$L/log" && ! grep -qi 'jellyfin server\|server 1\|more servers' "$L/log" && ok "the log says what the update did, and nothing of what it is for" || bad "what the log said of the update" "$(grep 'update:' "$L/log" | head -5)"
# The same update with somebody looking at it, in a browser: the screen is a page of its own and nothing else shows it.
V="$T/seen"; large "$V"; node "$QA/checks/update-screen.mjs" through "$BASE" "$TOKEN" >"$T/browser" 2>&1 & looking=$!
for _ in $(seq 1 200); do grep -q '^ready' "$T/browser" && break; sleep 0.1; done
start "$NEW" "$V"
if wait "$looking"; then ok "in a browser it draws every step, moves and never goes back, says when the database is ready and opens the page that was asked for ($(sed -n 's/^ok //p' "$T/browser"))"; else bad "the update's screen in a browser" "$(grep -v '^ready' "$T/browser" | head -8)"; fi
stop; rm -rf "$V"

section "The power goes in the middle of it"
# At many moments of the small history's update (over in a blink: these land in the start, the copy and the first
# writes), and then across the whole of the large one's, part by part. After each: the database is sound, and it is
# wholly as $FROM left it or wholly updated, never between; and the next start finishes it with nothing lost.
K="$T/kill"; wrong=(); part=0; between=0; moments="$(seq 0.004 0.003 0.1) 0.12 0.15 0.18 0.2 0.25 0.3 0.35 0.4 0.5 0.6 0.8 1 1.5 2 3"
for at in $moments; do
  fresh "$K"; start "$NEW" "$K"; sleep "$at"; kill9
  intact "$K" || wrong+=("after ${at}s: the database is damaged")
  was=$(shape "$K" "$S0"); case "$was" in old|updated) ;; *) between=$((between + 1)); wrong+=("after ${at}s: the database is $was") ;; esac
  [ "$(version "$K")" = "$FROM" ] && [ -n "$(ls "$K/pre-update-backups" 2>/dev/null)" ] && part=$((part + 1))
  if boot "$NEW" "$K"; then
    n=$(q "$K" 'SELECT COUNT(*) FROM playbacks'); [ "$n" = "$P0" ] || wrong+=("after ${at}s: $n plays, not $P0")
    [ "$(version "$K")" = "$VERSION" ] || wrong+=("after ${at}s: the next start did not finish the update")
    stop
    [ "$(shape "$K" "$S0")" = updated ] || wrong+=("after ${at}s: the next start left it $(shape "$K" "$S0")")
    good=0; for c in $(copies "$K" "$FROM"); do [ "$(sqlite3 "$c" 'PRAGMA integrity_check; PRAGMA user_version' 2>/dev/null | tr '\n' ' ')" = "ok $S0 " ] && good=1; done
    [ "$good" = 1 ] || wrong+=("after ${at}s: no whole copy from before the update is left")
  else wrong+=("after ${at}s: it does not start again: $(tail -1 "$K/log")"); fi
done
[ ${#wrong[@]} = 0 ] && ok "killed at $(wc -w <<<"$moments") moments from 4 ms to 3 s ($part of them part way): the next start finished it every time, nothing lost" || bad "a kill in the middle of an update" "${wrong[@]}"
wrong=(); old=0; done_=0; n_at=${QA_UPGRADE_KILLS:-24}
for at in $(python3 -c "import sys; t, n = int(sys.argv[1]) / 1000, int(sys.argv[2]); print(' '.join(f'{t * (i + 0.5) / n:.3f}' for i in range(n)))" "$TU" "$n_at"); do
  large "$K"; start "$NEW" "$K"; sleep "$at"; kill9
  intact "$K" || wrong+=("after ${at}s: the database is damaged")
  was=$(shape "$K" "$S0"); case "$was" in old) old=$((old + 1)) ;; updated) done_=$((done_ + 1)) ;; *) wrong+=("after ${at}s: the database is $was") ;; esac
  if boot "$NEW" "$K"; then
    stop
    [ "$(shape "$K" "$S0") $(q "$K" 'SELECT COUNT(*) FROM playbacks')" = "updated $PL" ] || wrong+=("after ${at}s: the next start left it $(shape "$K" "$S0") with $(q "$K" 'SELECT COUNT(*) FROM playbacks') plays")
    sums "$K" "$T/large.db" >"$T/large-kill"; for t in audit server_events; do sed -i "/^$t /d" "$T/large-kill"; done
    [ "$(grouped "$K")" = 0 ] || wrong+=("after ${at}s: plays were taken out of their group")
    diff -q "$T/large-before" "$T/large-kill" >/dev/null || wrong+=("after ${at}s: rows changed: $(diff "$T/large-before" "$T/large-kill" | head -3 | tr '\n' ' ')")
    good=0; for c in $(copies "$K" "$FROM"); do [ "$(sqlite3 "$c" 'PRAGMA integrity_check; PRAGMA user_version; SELECT COUNT(*) FROM playbacks' 2>/dev/null | tr '\n' ' ')" = "ok $S0 $PL " ] && good=1; done
    [ "$good" = 1 ] || wrong+=("after ${at}s: no whole copy from before the update is left")
  else wrong+=("after ${at}s: it does not start again: $(tail -1 "$K/log")"); fi
done
LOOSE=
[ ${#wrong[@]} = 0 ] && [ "$old" -gt 2 ] && ok "the large history killed at $n_at moments across its $TU ms: wholly as $FROM left it $old times, wholly updated $done_ times, never between; every next start finished it with every row as it was" \
  || bad "a kill in the middle of a long update" "as the old version left it $old times of $n_at (too few to have landed inside it?)" "${wrong[@]}"

section "No room on the disk"
# The copy taken first cannot be written: a file may be no larger than half the database here (what a FAT disk does to a
# database past 4 GB). That is not a full disk, and making room would not help, so it is not called one. The update
# stops there, and its screen stays up to say so, with Try again, which stops the same way.
F="$T/full"; fresh "$F"; size=$(( $(stat -c %s "$F/finstats.db") / 1024 ))
if LIMIT_KB=$((size / 2)) boot "$NEW" "$F"; then bad "it updated without a copy of the data"; stop; else check "the update stops when the copy does not fit, and its screen stays up to say so" "$CODE $(curl -s -m 2 -o /dev/null -w '%{http_code}' "$BASE/api/status")" "stopped 503"; fi
said() { python3 -c '
import json, sys
try: u = json.loads(sys.argv[1])
except Exception as e: print("no answer", sys.argv[1][:80]); sys.exit()
f = u.get("failed") or {}
print(u.get("state"), f.get("kind"), "needs" if f.get("needs_bytes") else "-", "free" if f.get("free_bytes") is not None else "-", "said" if f.get("said") else "-", [s["state"] for s in u["steps"]].count("failed"))' "$1"; }
check "…to an administrator with what the error said, and not as a disk without room" "$(said "$(curl -s -m 2 -b "finstats_session=$TOKEN" "$BASE/api/update")")" "failed other needs - said 1"
check "…and to a stranger that it stopped, and no more" "$(said "$(curl -s -m 2 "$BASE/api/update")")" "failed other - - - 1"
check "…on the update's page, with the app's own requests still told to wait" "$(curl -s -m 2 "$BASE/" | grep -c 'assets/js/update.js') $(curl -s -m 2 -o /dev/null -w '%{http_code}' "$BASE/api/summary")" "1 503"
again=$(curl -s -m 2 -o /dev/null -w '%{http_code}' -X POST -H "Origin: $BASE" "$BASE/api/update/retry"); stopped=
for _ in $(seq 1 200); do sleep 0.05; case "$(curl -s -m 2 "$BASE/api/update")" in *'"state":"failed"'*) stopped=again; break ;; esac; done
check "Try again tries it, and it stops the same way" "$again $stopped $(grep -c 'trying the update again' "$F/log")" "202 again 1"
if out=$(node "$QA/checks/update-screen.mjs" stopped "$BASE" "$TOKEN" 2>&1); then ok "in a browser it says so, with Try again, which tries it again"; else bad "the update's screen in a browser, when it stopped" "$(head -8 <<<"$out")"; fi
kill9
check "…and nothing has touched the database" "$(schema "$F") $(version "$F") $(q "$F" 'SELECT COUNT(*) FROM playbacks') $(shape "$F" "$S0")" "$S0 $FROM $P0 old"
if [ -z "$ASIS" ]; then boot "$OLD" "$F" && ok "…so $FROM still starts" || bad "$FROM does not start after that" "$(tail -3 "$F/log")"; stop; fi
boot "$NEW" "$F" && ok "with room again, the update goes through" || bad "the update does not go through afterwards" "$(tail -3 "$F/log")"; stop
check "…with every play, each with its server" "$(q "$F" 'SELECT COUNT(*) FROM playbacks') $(shape "$F" "$S0")" "$P0 updated"

# A data folder with less room than the update asks for (a disk of its own, as large as the folder and a little more):
# refused before anything is touched, no copy begun, with what it needs and what there is.
if unshare -rm true 2>/dev/null; then
  R="$T/room"; mkdir -p "$R"; mb=$(( $(du -sm "$D" | cut -f1) + 48 ))
  unshare -rm bash -s "$R" "$D" "$NEW" "$APP" "$TOKEN" "$mb" "$FROM" >"$T/room.out" 2>&1 <<'IN'
R=$1; D=$2; NEW=$3; APP=$4; TOKEN=$5; FROM=$7; BASE=http://127.0.0.1:$APP
mount -t tmpfs -o "size=${6}m,mode=700" tmpfs "$R" || { echo "MOUNT no"; exit 0; }
cp -r "$D"/. "$R"/; : >"$R/log"; before=$(sqlite3 "$R/finstats.db" .dump | sha256sum | cut -c1-16)
FINSTATS_DATA_DIR="$R" FINSTATS_BIND="127.0.0.1:$APP" TZ=Europe/Oslo "$NEW" >>"$R/log" 2>&1 & P=$!
for _ in $(seq 1 300); do case "$(curl -s -m 2 "$BASE/api/status")" in *'"failed":true'*|*'"configured"'*) break ;; esac; kill -0 $P 2>/dev/null || break; sleep 0.05; done
echo "IN $(curl -s -m 2 -b "finstats_session=$TOKEN" "$BASE/api/update")"; echo "ANON $(curl -s -m 2 "$BASE/api/update")"
kill -9 $P 2>/dev/null; wait $P 2>/dev/null
echo "SAME $([ "$before" = "$(sqlite3 "$R/finstats.db" .dump | sha256sum | cut -c1-16)" ] && echo yes || echo no)"
echo "COPIES $(ls "$R/pre-update-backups" 2>/dev/null | grep -c "^finstats-$FROM-")"; echo "LOG $(sed 's/\x1b\[[0-9;]*m//g' "$R/log" | grep -c 'needs about .* free in the data folder')"
IN
  if grep -q '^MOUNT no' "$T/room.out"; then echo "  - a folder of its own size could not be made here: the refusal for lack of room is not run"; else
    check "a folder without the room is refused before anything is touched: no copy begun, the database as it was" "$(sed -n 's/^SAME //p; s/^COPIES //p; s/^LOG //p' "$T/room.out" | tr '\n' ' ')" "yes 0 1 "
    check "…with what it needs and what there is, to somebody signed in" "$(said "$(sed -n 's/^IN //p' "$T/room.out")")" "failed disk needs free said 1"
    check "…and to a stranger only that it is the disk" "$(said "$(sed -n 's/^ANON //p' "$T/room.out")")" "failed disk - - - 1"
  fi
else echo "  - no namespace of its own to mount a small folder in: the refusal for lack of room is not run"; fi

# The disk fills while the update runs: there was room when it began, and something else takes it all while the plays
# are being moved. The update stops and says it is the disk; nothing of it is in the database; and with the room
# given back, Try again finishes it with every row as it was.
if unshare -rm true 2>/dev/null; then
  mb=$(( $(du -sm "$BIG0" | cut -f1) * 4 + 512 )); rm -rf "$T/filled"; mkdir -p "$T/fills" "$T/filled"
  unshare -rm bash -s "$T/fills" "$BIG0" "$NEW" "$APP" "$TOKEN" "$mb" "$T/filled" >"$T/fills.out" 2>&1 <<'IN'
R=$1; D=$2; NEW=$3; APP=$4; TOKEN=$5; OUT=$7; BASE=http://127.0.0.1:$APP
mount -t tmpfs -o "size=${6}m,mode=700" tmpfs "$R" || { echo "MOUNT no"; exit 0; }
cp -r "$D"/. "$R"/; : >"$R/log"
plays() { curl -s -m 2 -b "finstats_session=$TOKEN" "$BASE/api/update" | python3 -c 'import json, sys
try: u = json.load(sys.stdin); p = u["steps"][2]; print(u["state"], p["state"], p["fraction"])
except Exception: print("- - 0")'; }
FINSTATS_DATA_DIR="$R" FINSTATS_BIND="127.0.0.1:$APP" TZ=Europe/Oslo "$NEW" >>"$R/log" 2>&1 & P=$!
when=never; for _ in $(seq 1 3000); do read -r _ st fr <<<"$(plays)"; [ "$st" = running ] && python3 -c "import sys; sys.exit(0 if float('$fr') >= 0.25 else 1)" && { when=$fr; break; }; [ "$st" = done ] && break; kill -0 $P 2>/dev/null || break; sleep 0.01; done
# Written until nothing more fits: asked for in one piece, the room measured a moment before was already less.
dd if=/dev/zero of="$R/somebody-elses-file" bs=1M 2>/dev/null; [ -s "$R/somebody-elses-file" ] || echo "FILL no"
echo "FILLED $when"
for _ in $(seq 1 1200); do s=$(curl -s -m 2 "$BASE/api/status"); case "$s" in *'"failed":true'*|*'"configured"'*) break ;; esac; kill -0 $P 2>/dev/null || break; sleep 0.05; done
echo "STATUS $(curl -s -m 2 -o /dev/null -w '%{http_code}' "$BASE/api/status") $(kill -0 $P 2>/dev/null && echo alive || echo gone)"
echo "IN $(curl -s -m 2 -b "finstats_session=$TOKEN" "$BASE/api/update")"; echo "ANON $(curl -s -m 2 "$BASE/api/update")"
# What anybody else opening the database sees while the screen waits: all of it, none of the update.
echo "THEN $(sqlite3 "file:$R/finstats.db?mode=ro" "PRAGMA quick_check; SELECT COUNT(*) FROM sqlite_master WHERE name = 'servers'; SELECT COUNT(*) FROM playbacks; SELECT COUNT(*) FROM playbacks WHERE user_id LIKE '1:%'" 2>&1 | tr '\n' ' ')"
echo "LEFT $(du -sm "$R/finstats.db-wal" 2>/dev/null | cut -f1) MB written ahead, $(ls "$R" | grep -c -- '-journal$') journals, $(ls "$R/pre-update-backups" 2>/dev/null | grep -c '\.db$') copies"
rm -f "$R/somebody-elses-file"
echo "RETRY $(curl -s -m 2 -o /dev/null -w '%{http_code}' -X POST -H "Origin: $BASE" "$BASE/api/update/retry")"
for _ in $(seq 1 2400); do s=$(curl -s -m 2 "$BASE/api/status"); case "$s" in *'"failed":true'*) echo "AGAIN $(curl -s -m 2 -b "finstats_session=$TOKEN" "$BASE/api/update" | cut -c1-600)"; break ;; *'"updating":true'*|'') ;; *) echo "UP yes"; break ;; esac; kill -0 $P 2>/dev/null || { echo "UP gone"; break; }; sleep 0.05; done
kill $P 2>/dev/null; wait $P 2>/dev/null
sqlite3 "$R/finstats.db" 'PRAGMA wal_checkpoint(TRUNCATE)' >/dev/null 2>&1; cp "$R/finstats.db" "$OUT/finstats.db"; sed 's/\x1b\[[0-9;]*m//g' "$R/log" | grep -iE 'error|warn|update' | tail -12 | sed 's/^/LOG /'
IN
  if grep -q '^MOUNT no\|^FILL no' "$T/fills.out"; then echo "  - a folder of its own size could not be made or filled here: the disk filling half way is not run ($(grep -v '^IN \|^ANON \|^AGAIN ' "$T/fills.out" | head -4 | tr '\n' ' ' | cut -c1-300))"; else
    when=$(sed -n 's/^FILLED //p' "$T/fills.out")
    case "$when" in never|'') bad "the disk was never filled while the plays were being moved" "$(head -5 "$T/fills.out")" ;; *)
      check "the disk filled while the plays were being moved ($(python3 -c "print(round(float('$when') * 100))") % of them): the update stops and the screen stays up" "$(sed -n 's/^STATUS //p' "$T/fills.out")" "503 alive"
      check "…and says it is the disk, to somebody signed in and to a stranger" "$(said "$(sed -n 's/^IN //p' "$T/fills.out")") | $(said "$(sed -n 's/^ANON //p' "$T/fills.out")")" "failed disk needs - said 1 | failed disk - - - 1"
      check "…with the database whole and nothing of the update in it" "$(sed -n 's/^THEN //p' "$T/fills.out")" "ok 0 $PL 0 "
      check "with the room given back, Try again finishes it" "$(sed -n 's/^RETRY //p; s/^UP //p' "$T/fills.out" | tr '\n' ' ')" "202 yes "
      LOOSE="'playbacks.group_id'"; sums "$T/filled" "$T/large.db" >"$T/large-filled"; for t in audit server_events; do sed -i "/^$t /d" "$T/large-filled"; done
      diff "$T/large-before" "$T/large-filled" >"$T/diff" && [ "$(shape "$T/filled")" = updated ] && [ "$(grouped "$T/filled")" = 0 ] && ok "…with every row as it was, each id with its server ($(sed -n 's/^LEFT //p' "$T/fills.out") when it stopped)" || bad "after a full disk and Try again the history is not what it was" "$(cat "$T/diff")" "$(shape "$T/filled")" "$(grep '^AGAIN\|^LOG' "$T/fills.out" | cut -c1-300)"
      LOOSE= ;;
    esac
  fi
fi

[ -n "${QA_UPGRADE_DB:-}" ] && exit $fail

section "Jellyfin is away, or answers nothing, when it updates"
A="$T/away"; fresh "$A"; mock
boot "$NEW" "$A" && ok "it starts without Jellyfin" || bad "it does not start without Jellyfin (exit $CODE)" "$(tail -3 "$A/log")"
sleep 4; check "…with the library as it was" "$(q "$A" 'SELECT COUNT(*) FROM items WHERE removed = 0')" "$L0"
mock jellyfin-breakable LIB_ITEMS=400; api -o /dev/null -X POST "$BASE/api/tasks/sync_libraries/run"
check "…and reads it when Jellyfin is back" "$(for _ in $(seq 300); do [ "$(state sync_libraries | cut -d' ' -f1)" = ok ] && { echo ok; break; }; sleep 0.1; done)" ok; stop
fresh "$A"; curl -sf "$JFB/qa/items?mode=empty" >/dev/null; boot "$NEW" "$A"; for _ in $(seq 100); do kill -0 "$FIN" 2>/dev/null || break; sleep 0.1; done
check "a Jellyfin that says the library is empty takes nothing away" "$(q "$A" 'SELECT COUNT(*) FROM items WHERE removed = 0') $(q "$A" 'SELECT COUNT(*) FROM playbacks')" "$L0 $P0"; kill9
curl -sf "$JFB/qa/items?mode=normal" >/dev/null; boot "$NEW" "$A" && [ "$(await sync_libraries)" = ok ] && ok "…and the next start reads it" || bad "it does not recover" "$(tail -3 "$A/log")"; stop

section "Somebody is watching while it updates"
mock jellyfin; W="$T/watch"; mkdir -p "$W"
FINSTATS_DATA_DIR="$W" "$OLD" relink >/dev/null 2>&1
q "$W" "INSERT OR REPLACE INTO settings(key, value) VALUES ('jellyfin_url', '$JFB'), ('jellyfin_api_key', 'qa-key'), ('settings', '{\"allow_user_login\": true, \"public_ip_lookup\": false, \"min_play_s\": 0}')"
# A play is written down every so often, and one of under ten seconds is not kept over a restart: so until there is half a minute of it.
heard() { q "$W" "SELECT COALESCE(MIN(duration_s), 0) FROM playbacks WHERE active = 1"; }
who() { q "$W" "SELECT group_concat(id || ' ' || item_id || ' ' || started_at) FROM (SELECT * FROM playbacks WHERE active = 1 ORDER BY id)" | unserver; }
until_heard() { for _ in $(seq 180); do [ "$(heard)" -ge "$1" ] && return 0; sleep 1; done; return 1; }
boot "$OLD" "$W" || bad "$FROM did not start"
until_heard 30 && ok "$FROM is recording $(q "$W" 'SELECT COUNT(*) FROM playbacks WHERE active = 1') plays" || bad "$FROM records nothing to go on with" "$(who)"
was=$(who); t_old=$(heard); stop; boot "$NEW" "$W" || bad "the update did not start" "$(tail -3 "$W/log")"
until_heard $((t_old + 20)); rc=$?
check "the same plays go on, none begun twice" "$(who)" "$was"
[ $rc = 0 ] && ok "…and their time goes on counting ($t_old s, then $(heard) s)" || bad "their time stands still" "$t_old s, then $(heard) s"; stop

section "A jump from older releases"
mock jellyfin-breakable LIB_ITEMS=400
for v in $OLDER; do
  B=$(old_binary "$v"); J="$T/jump-$v"; mkdir -p "$J"
  FINSTATS_DATA_DIR="$J" "$B" import-jellystat "$T/demo/demo-backup.jsonl" >"$J/log" 2>&1 || { bad "$v did not import the demo history" "$(tail -2 "$J/log")"; continue; }
  q "$J" "INSERT OR REPLACE INTO settings(key, value) VALUES ('jellyfin_url', '$JFB'), ('jellyfin_api_key', 'qa-key'); INSERT OR REPLACE INTO users(id, name, is_admin, updated_at) VALUES ('$ADMIN', 'admin', 1, $now);"
  q "$J" "INSERT OR REPLACE INTO sessions(token_hash, user_id, user_name, is_admin, created_at, expires_at) VALUES ('$HASH', '$ADMIN', 'qa', 1, $now, $((now + 86400)))"
  boot "$B" "$J" || { bad "$v did not start" "$(tail -2 "$J/log")"; continue; }; sleep 4; stop
  n=$(q "$J" "SELECT COUNT(*) || ' plays, ' || SUM(duration_s) || ' s' FROM playbacks"); s=$(schema "$J"); : >"$J/log"
  if boot "$NEW" "$J"; then
    r=$(await sync_libraries); stop; m=$(q "$J" "SELECT COUNT(*) || ' plays, ' || SUM(duration_s) || ' s' FROM playbacks")
    left=$(walk "$J")
    [ "${n%% *}" -gt 100 ] && [ "$m" = "$n" ] && [ "$r" = ok ] && intact "$J" && [ -z "$(errors "$J")" ] && [ -z "$left" ] && ok "$v (database version $s): $n, every id with its server" || bad "from $v (database version $s)" "before: $n" "after:  $m" "library: $r" "$(errors "$J")" "ids without their server: $left"
  else bad "from $v it does not start (exit $CODE)" "$(tail -3 "$J/log")"; fi
done
exit $fail
