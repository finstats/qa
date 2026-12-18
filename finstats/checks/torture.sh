#!/usr/bin/env bash
# The database, tortured. finstats is the only copy of somebody's viewing history, so what it must survive is
# listed here and done to it for real, on throwaway copies of the generated seed:
#
#   kill -9 in the middle of an import, a restore, a backup and the pre-update snapshot · a kill -9 under a storm
#   of acknowledged writes (every write it said it made must still be there) · forty clients at once, with an
#   import and a backup running · a database file that is damaged, cut short, somebody else's, a folder,
#   read-only · a disk that fills up mid-import · a hundred and twenty thousand plays: memory, speed, the size of
#   the journal · a backup restored twice · the place database replaced in place under a running finstats.
#
# Ports 8601-8602 (see the map at the top of run.sh). Nothing here touches ./data.
node "$(dirname "${BASH_SOURCE[0]}")/torture-download.test.mjs" || exit 1
APP=8601; JF=8602
# shellcheck source=solo.sh
source "$(dirname "${BASH_SOURCE[0]}")/solo.sh"

# ---------------------------------------------------------------------------------------------------
section "kill -9 in the middle of an import: all of it or none of it, every time"
D="$T/big"; fresh "$D"
wrong=()
for delay in 0.3 0.8 1.5 2.5 4; do
  boot "$D" || { wrong+=("finstats did not start again after a kill"); break; }
  import_bulk >/dev/null & up=$!
  sleep "$delay"; kill9; wait "$up" 2>/dev/null
  integrity "$D" || wrong+=("after a kill ${delay}s in: the database fails its integrity check")
  n=$(plays "$D"); [ "$n" = "$P0" ] || [ "$n" = "$((P0 + N_BULK))" ] || wrong+=("after a kill ${delay}s in: $n plays, neither $P0 nor $((P0 + N_BULK)), so half an import was kept")
done
[ ${#wrong[@]} -eq 0 ] && ok "five imports of $N_BULK plays killed at 0.3–4 s: each left the history whole, before or after" || bad "an import killed half way" "${wrong[@]}"

boot "$D" || bad "finstats did not start after the kills"
t0=$(ms); [ "$(import_bulk)" = 202 ] || bad "the import was not accepted"
peak=0
while [ "$(task import | cut -d' ' -f1)" = running ]; do r=$(awk '/VmHWM/ {print $2}' "/proc/$FIN/status" 2>/dev/null); [ -n "$r" ] && peak=$r; sleep 0.2; done
took=$(( $(ms) - t0 )); st=$(task import)
n=$(plays "$D")
[ "${st%% *}" = ok ] && [ "$n" = "$((P0 + N_BULK))" ] && ok "and once left alone it finishes: exactly $N_BULK plays added" "" || bad "the import did not finish cleanly" "task: $st" "plays: $n, expected $((P0 + N_BULK))"
[ "$took" -lt 60000 ] && ok "$N_BULK plays imported in $((took / 1000)) s" || bad "importing $N_BULK plays took $((took / 1000)) s, in one write transaction, while the collector's own writes wait at most 15 s"
[ "$peak" -gt 0 ] && [ "$peak" -lt 614400 ] && ok "the import's peak memory: $((peak / 1024)) MB, for a $(( $(stat -c%s "$BULK") / 1048576 )) MB file" || bad "the import's peak memory was $((peak / 1024)) MB (budget 600 MB)"

# ---------------------------------------------------------------------------------------------------
stop; t0=$(ms); boot "$D"; took=$(( $(ms) - t0 ))
[ "$took" -lt 10000 ] && ok "a restart on $((P0 + N_BULK)) plays answers in $took ms" || bad "a restart on $((P0 + N_BULK)) plays took $((took / 1000)) s before it answered anybody" "$(grep -vE 'INFO (finstats|applied)' "$D/finstats.log" | tail -3)"

section "$((P0 + N_BULK)) plays: every page still answers in time, and the journal does not keep the import's size"
slow=()
for p in '/api/summary' '/api/stats/overview?days=0' '/api/stats/overview?days=30' '/api/stats/top?kind=series&days=0' '/api/stats/top?kind=users&days=0' '/api/stats/heatmap?days=0' \
         '/api/stats/playback?days=0' '/api/stats/insights?days=0' '/api/stats/files?days=0' '/api/stats/groups?days=0' '/api/activity?days=0&per_page=50' '/api/activity?days=0&per_page=50&page=2000' \
         '/api/users' "/api/users/$ALEX?days=0" "/api/users/$ALEX/timeline" '/api/recap?year=2025' '/api/recap?year=last12' '/api/library/insights' '/api/search?q=the' '/api/libraries'; do
  r=$(curl -s -o /dev/null -w '%{http_code} %{time_total}' -b "finstats_session=$TOKEN" "$BASE$p")
  c=${r%% *}; s=${r#* }; msx=$(awk -v s="$s" 'BEGIN { printf "%d", s * 1000 }')
  { [ "$c" = 200 ] && [ "$msx" -lt 3000 ]; } || slow+=("$p → $c in ${msx} ms")
done
[ ${#slow[@]} -eq 0 ] && ok "20 pages under 3 s each on $((P0 + N_BULK)) plays" || bad "pages that are too slow, or broken, on a big history" "${slow[@]}"
sleep 3
wal=$(stat -c%s "$D/finstats.db-wal" 2>/dev/null || echo 0)
[ "$wal" -le $((64 * 1048576)) ] && ok "the write-ahead journal is $((wal / 1048576)) MB after the import, not the import's size kept for ever" || bad "the write-ahead journal stays $((wal / 1048576)) MB after the import" "SQLite reuses the file but never shrinks it without journal_size_limit: that much disk, for good"

# ---------------------------------------------------------------------------------------------------
section "kill -9 while a backup is written: only complete backups are offered, and fresh parts are preserved"
[ "$(code -X POST "$BASE/api/backups" -H 'Content-Type: application/json' -d '{}')" = 202 ] || bad "a backup was not started"
sleep 0.4; kill9
# A fresh abandoned part may still belong to another process (Backups 9).
part_sums="$T/backup-parts.sha256"
find "$D/backups" -maxdepth 1 -name '*.part' -type f -exec sha256sum {} + >"$part_sums"
boot "$D" || bad "finstats did not start after a kill during a backup"
listed=$(api "$BASE/api/backups" | "$QA_TOOLS/qa-check" backups names)
broken=()
for b in $listed; do api "$BASE/api/backups/$b" -o "$T/dl.gz"; gzip -t "$T/dl.gz" 2>/dev/null || broken+=("$b"); done
[ ${#broken[@]} -eq 0 ] && ok "the half-written backup is not offered (${listed:-none} listed)" || bad "a broken backup is offered for download or restore" "${broken[@]}"
st="not accepted"
[ "$(code -X POST "$BASE/api/backups" -H 'Content-Type: application/json' -d '{}')" = 202 ] && st=$(wait_task backup 120)
[ "${st%% *}" = ok ] || { bad "the next backup failed: $st"; exit 1; }
if [ -s "$part_sums" ]; then
  sha256sum --check --status "$part_sums" && ok "the next backup preserves the fresh abandoned parts" || bad "a fresh abandoned part was removed or changed"
else
  echo "  INFO: no fresh part remained after the kill; preservation was not exercised in this run (covered deterministically by backup unit tests)."
fi
BACKUP=$(api "$BASE/api/backups" | "$QA_TOOLS/qa-check" backups first)
[[ "$BACKUP" =~ ^finstats-backup-[0-9]{8}-[0-9]{6}\.jsonl\.gz$ ]] || { bad "no valid completed backup was listed"; exit 1; }
# code() discards the body with its own -o; use api() when saving the response.
backup_status=$(api "$BASE/api/backups/$BACKUP" -o "$T/big.jsonl.gz" -w '%{http_code}')
backup_bytes=$(stat -c%s "$T/big.jsonl.gz" 2>/dev/null || echo 0)
[ "$backup_status" = 200 ] && [ -s "$T/big.jsonl.gz" ] && gzip -t "$T/big.jsonl.gz" 2>"$T/backup-gzip.err" || {
  bad "the completed backup could not be downloaded intact" "HTTP $backup_status; $backup_bytes bytes" "$(cat "$T/backup-gzip.err" 2>/dev/null)"; exit 1;
}
gzip -cd "$T/big.jsonl.gz" >"$T/backup.jsonl" || { bad "the backup could not be unpacked"; exit 1; }
[ "$(head -n 1 "$T/backup.jsonl" | "$QA_TOOLS/qa-check" json finstats_backup)" = 1 ] || { bad "the backup has no FinStats header"; exit 1; }
rm "$T/backup.jsonl"
stop

# ---------------------------------------------------------------------------------------------------
section "kill -9 in the middle of a restore, then the restore again: the same history, and again changes nothing"
E="$T/restore"; fresh "$E"
wrong=()
for delay in 0.5 1.5 3; do
  boot "$E" || { wrong+=("finstats did not start after a kill during a restore"); break; }
  code -X POST --data-binary @"$T/big.jsonl.gz" -H 'Content-Type: application/gzip' "$BASE/api/backups/restore" >/dev/null & up=$!
  sleep "$delay"; kill9; wait "$up" 2>/dev/null
  integrity "$E" || wrong+=("after a kill ${delay}s in: the database fails its integrity check")
  n=$(plays "$E"); [ "$n" -ge "$P0" ] && [ "$n" -le "$((P0 + N_BULK))" ] || wrong+=("after a kill ${delay}s in: $n plays outside the original-to-complete bounds")
done
[ ${#wrong[@]} -eq 0 ] && ok "three restores killed at 0.5–3 s: each left an intact database with committed batches" || bad "an interrupted restore damaged the history" "${wrong[@]}"
fp() { q "$1" "select count(*), total(started_at), total(duration_s), count(distinct source_id), (select count(*) from playback_events), (select count(*) from manual_seen) from playbacks"; }
boot "$E"
st="not accepted"
[ "$(code -X POST --data-binary @"$T/big.jsonl.gz" -H 'Content-Type: application/gzip' "$BASE/api/backups/restore")" = 202 ] && st=$(wait_task restore 300)
first=$(fp "$E")
[ "${st%% *}" = ok ] && [ "$first" = "$(fp "$D")" ] && ok "restored in full, the history is the one that was backed up" || bad "a restore did not reproduce the backup" "task: $st" "restored: $first" "original: $(fp "$D")"
st="not accepted"
[ "$(code -X POST --data-binary @"$T/big.jsonl.gz" -H 'Content-Type: application/gzip' "$BASE/api/backups/restore")" = 202 ] && st=$(wait_task restore 300)
[ "${st%% *}" = ok ] && integrity "$E" && [ "$(fp "$E")" = "$first" ] && ok "the same backup restored a second time changes nothing" || bad "restoring the same backup twice doubled something" "$first → $(fp "$E")"
stop

# ---------------------------------------------------------------------------------------------------
section "kill -9 while the pre-update snapshot is written: a good snapshot is never pushed out by broken ones"
S="$T/snap"; rm -rf "$S"; cp -r "$D" "$S"; rm -rf "$S/pre-update-backups"
q "$S" "UPDATE settings SET value = '1.0.0' WHERE key = 'app_version'"
t0=$(ms); boot "$S"; snap_ms=$(( $(ms) - t0 )); stop
good=$(ls "$S/pre-update-backups"/*.db 2>/dev/null | head -1)
[ -n "$good" ] || bad "an update took no snapshot at all"
# Killed the moment a new file appears in the folder, while the copy is being written, which is the case that
# matters: a half-written copy under a finished copy's name counts toward the three kept and pushes a good one out.
for n in 1 2 3 4; do
  q "$S" "UPDATE settings SET value = '1.0.0' WHERE key = 'app_version'"
  before=$(ls "$S/pre-update-backups" | wc -l)
  start "$S"
  for _ in $(seq 1 2000); do [ "$(ls "$S/pre-update-backups" 2>/dev/null | wc -l)" -gt "$before" ] && break; sleep 0.002; done
  kill9
  ls "$S/pre-update-backups" | grep -q "\.db$" || true
done
invalid=()
# Whole means it holds the history: SQLite calls an empty file a valid empty database, which is what a kill leaves.
for f in "$S/pre-update-backups"/*.db; do
  { [ "$(sqlite3 "$f" 'PRAGMA quick_check' 2>&1)" = ok ] && [ "$(sqlite3 "$f" 'select count(*) from playbacks' 2>/dev/null)" = "$(plays "$S")" ]; } || invalid+=("$(basename "$f") ($(stat -c%s "$f") bytes)")
done
stray=$(ls "$S/pre-update-backups" | grep -v '\.db$' | head -3)
[ -z "$stray" ] || invalid+=("left beside them: $stray")
[ ${#invalid[@]} -eq 0 ] && ok "four updates killed while their snapshot was being written: every snapshot kept is a whole database" || bad "a snapshot cut short is kept under a snapshot's name, where it counts toward the three kept" "${invalid[@]}"
[ -f "$good" ] && ok "the last good snapshot is still there" || bad "the last good snapshot was pruned to make room for half-written ones" "$(ls -la "$S/pre-update-backups" | tail -n +2)"
q "$S" "UPDATE settings SET value = '1.0.0' WHERE key = 'app_version'"
boot "$S" && stop
leftover=$(ls "$S/pre-update-backups" | grep -v '\.db$' | head -3)
[ -z "$leftover" ] && ok "the next update's snapshot completes and nothing half-written is left beside it" || bad "partial snapshot files are left behind" "$leftover"

# ---------------------------------------------------------------------------------------------------
section "a storm of acknowledged writes, then kill -9: everything finstats said it wrote is there"
G="$T/storm"; fresh "$G"; boot "$G"
"$QA_TOOLS/qa-load" storm "$BASE" "$TOKEN" 8 "$T/acks.jsonl" "$EPISODES" >"$T/storm1.json" 2>&1 & storm=$!
sleep 4; kill9; wait "$storm"
integrity "$G" || bad "the database fails its integrity check after a kill during a storm of writes"
boot "$G" || bad "finstats did not start after the storm"
lost=$("$QA_TOOLS/qa-check" acks "$T/acks.jsonl" "$G/finstats.db" "$ALEX")
case "$lost" in ok*) ok "all ${lost#ok } acknowledged writes (keys made and revoked, episodes marked, settings) survived the kill" ;; *) bad "an acknowledged write did not survive a kill -9" "$lost" ;; esac

section "forty clients at once, with an import and a backup running: nobody gets a 500, nothing is locked out"
stop; rm -rf "$G"; cp -r "$D" "$G"; : >"$G/finstats.log"; boot "$G"
head -3001 "$BULK" | sed 's/bulk/storm/' >"$T/small.jsonl"
"$QA_TOOLS/qa-load" storm "$BASE" "$TOKEN" 12 "$T/acks2.jsonl" "$EPISODES" >"$T/storm2.json" 2>&1 & storm=$!
sleep 1; code -X POST --data-binary @"$T/small.jsonl" -H 'Content-Type: application/octet-stream' "$BASE/api/import/jellystat" >/dev/null
sleep 1; code -X POST "$BASE/api/backups" -H 'Content-Type: application/json' -d '{}' >/dev/null
wait "$storm"
tally=$(cat "$T/storm2.json")
se=$(echo "$tally" | "$QA_TOOLS/qa-check" json requests server_errors refused)
set -- $se
locked=$(grep -cE 'database is locked|SQLITE_BUSY|pool exhausted|timed out waiting for connection' "$G/finstats.log")
{ [ "${2:-1}" = 0 ] && [ "${3:-1}" = 0 ] && [ "$locked" = 0 ]; } && ok "$1 requests from 21 clients in 12 s with an import and a backup running: no 5xx, none refused, nothing locked" \
  || bad "the storm broke something" "$tally" "$locked lock errors in the log" "$(grep -E 'locked|BUSY|exhausted' "$G/finstats.log" | head -3)"
[ "$(wait_task import 120 | cut -d' ' -f1)" = ok ] && [ "$(wait_task backup 120 | cut -d' ' -f1)" = ok ] && ok "the import and the backup that ran under the storm both finished" || bad "an import or a backup failed under load" "$(task import)" "$(task backup)"
stop; integrity "$G" && ok "the database passes its integrity check afterwards" || bad "the database fails its integrity check after the storm"
[ -z "$(panics "$G")" ] || bad "a panic under load" "$(panics "$G")"

# ---------------------------------------------------------------------------------------------------
section "a database file that is not what it should be: refused at once, by name, and left exactly as it was"
refused() { # name, a function that spoils the copy in $d
  local d="$T/c-$1"; fresh "$d"; "$2" "$d"
  local before; before=$(sha256sum "$d/finstats.db" 2>/dev/null | cut -d' ' -f1)
  local t0; t0=$(ms); start "$d"
  local up=no; for _ in $(seq 1 100); do curl -sf "$BASE/api/status" >/dev/null && { up=yes; break; }; kill -0 "$FIN" 2>/dev/null || break; sleep 0.05; done
  local took=$(( $(ms) - t0 )); kill9
  local after; after=$(sha256sum "$d/finstats.db" 2>/dev/null | cut -d' ' -f1)
  if [ "$up" = yes ]; then bad "$1: finstats started on it" "$(tail -2 "$d/finstats.log")"
  elif [ "$took" -gt 5000 ]; then bad "$1: $((took / 1000)) s before it gave up, and to a supervisor that is a hang"
  elif [ "$before" != "$after" ]; then bad "$1: the file was changed by a start that refused it"
  elif ! grep -q "Nothing was changed" "$d/finstats.log"; then bad "$1: the refusal does not say what happened to the file" "$(tail -3 "$d/finstats.log")"
  else ok "$1: refused in $took ms, file untouched"; fi
}
garbage()  { head -c 2000000 /dev/urandom >"$1/finstats.db"; }
halved()   { truncate -s $(( $(stat -c%s "$1/finstats.db") / 2 )) "$1/finstats.db"; }
foreign()  { rm -f "$1"/finstats.db*; sqlite3 "$1/finstats.db" "CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes(body) VALUES ('mine');"; }
folder()   { rm -f "$1"/finstats.db*; mkdir "$1/finstats.db"; }
readonly_() { chmod 444 "$1/finstats.db"; }
header()   { printf 'SQLite format 2\0' | dd of="$1/finstats.db" conv=notrunc 2>/dev/null; }
refused "random bytes" garbage
refused "cut in half" halved
refused "another program's database" foreign
refused "a folder where the file should be" folder
refused "read-only" readonly_
refused "an unreadable header" header
d="$T/c-empty"; fresh "$d"; : >"$d/finstats.db"; rm -f "$d/finstats.db-wal" "$d/finstats.db-shm"
boot "$d" && [ "$(curl -s "$BASE/api/status" | grep -o '"configured":false')" ] && ok "an empty file starts as a new install, as SQLite itself treats one" || bad "an empty database file did not start as a new install"
stop
d="$T/c-pages"; fresh "$d"
"$QA_TOOLS/qa-seed" corrupt "$d/finstats.db"   # 64 bytes flipped in the last quarter, the same ones every run
if boot "$d"; then
  for p in /api/summary '/api/activity?days=0&per_page=200' '/api/stats/overview?days=0' /api/libraries /api/users '/api/stats/insights?days=0'; do curl -s -o /dev/null -b "finstats_session=$TOKEN" "$BASE$p"; done
  sleep 1
  kill -0 "$FIN" 2>/dev/null && [ -z "$(panics "$d")" ] && ok "damaged pages deep in the file: finstats stays up and answers what it can" || bad "damaged pages crashed finstats" "$(panics "$d")"
  stop
else ok "damaged pages deep in the file: refused at start"; fi

# ---------------------------------------------------------------------------------------------------
section "the disk fills up in the middle of an import and of a backup: nothing is lost, and finstats carries on"
# The big history with room for 5 MB more in any one file: the journal an import needs, and a backup, cannot fit.
K="$T/full"; rm -rf "$K"; cp -r "$D" "$K"; rm -rf "$K/backups" "$K/pre-update-backups"; : >"$K/finstats.log"
PK=$(plays "$K")
"$QA_TOOLS/qa-seed" bulk "$BASEDIR/finstats.db" 40000 "$T/more.jsonl" more >/dev/null
LIMIT_KB=5120 boot "$K" || bad "finstats did not start with a nearly full disk"
c=$(code -X POST --data-binary @"$T/more.jsonl" -H 'Content-Type: application/octet-stream' "$BASE/api/import/jellystat")
st="upload refused ($c)"; [ "$c" = 202 ] && st=$(wait_task import 300)
alive=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/status")
{ [ "${st%% *}" != ok ] && [ "$alive" = 200 ]; } && ok "the import that does not fit is refused or fails ($st), and finstats keeps answering" || bad "a full disk during an import" "import: $st" "status: $alive"
[ "$(code -X POST "$BASE/api/backups" -H 'Content-Type: application/json' -d '{}')" = 202 ] && st=$(wait_task backup 120)
listed=$(api "$BASE/api/backups" | "$QA_TOOLS/qa-check" backups count)
{ [ "${st%% *}" = error ] && [ "$listed" = 0 ]; } && ok "a backup that does not fit fails and offers no half file" || bad "a full disk during a backup" "task: $st" "listed: $listed"
[ "$(code "$BASE/api/stats/overview?days=0")" = 200 ] && ok "reading still works on the full disk" || bad "reading broke on a full disk"
[ -z "$(ls "$K/backups"/*.part 2>/dev/null)" ] && ok "the backup that did not fit left no partial file" || bad "a backup that did not fit left its partial file" "$(ls -la "$K/backups")"
stop
{ integrity "$K" && [ "$(plays "$K")" = "$PK" ]; } && ok "afterwards the database is whole and holds exactly what it did" || bad "the full disk damaged the history" "plays: $(plays "$K"), expected $PK"
boot "$K"; [ "$(code -X POST --data-binary @"$T/more.jsonl" -H 'Content-Type: application/octet-stream' "$BASE/api/import/jellystat")" = 202 ] && st=$(wait_task import 300)
{ [ "${st%% *}" = ok ] && [ "$(plays "$K")" = "$((PK + 40000))" ]; } && ok "with room again, the same import goes through" || bad "the import failed with room to spare after a full disk" "$st" "plays: $(plays "$K")"
stop
[ -z "$(panics "$K")" ] || bad "a panic on a full disk" "$(panics "$K")"

# ---------------------------------------------------------------------------------------------------
section "the place database replaced in place under a running finstats"
M="$T/geo"; fresh "$M"; mkdir -p "$M/geoip"
mmdb=$(ls "$QA/.cache/geoip"/*.mmdb 2>/dev/null | tail -1)
if [ -z "$mmdb" ]; then ok "(skipped: no .mmdb in qa/.cache/geoip)"; else
  cp "$mmdb" "$M/geoip/"; live="$M/geoip/$(basename "$mmdb")"
  boot "$M" || bad "finstats did not start with a place database"
  movie=$(q "$M" "select id from items where type = 'Movie' limit 1")
  extra() { # addresses… → sessions of sam watching from them
    local list=""; local i=0
    for ip in "$@"; do i=$((i + 1)); list="$list${list:+,}{\"Id\":\"geo$RANDOM$i\",\"UserId\":\"$(printf %s usam | md5sum | cut -d' ' -f1)\",\"UserName\":\"sam\",\"Client\":\"x\",\"DeviceName\":\"x\",\"DeviceId\":\"geo-$ip\",\"RemoteEndPoint\":\"$ip\",\"NowPlayingItem\":{\"Id\":\"${movie#*:}\",\"Name\":\"x\",\"Type\":\"Movie\",\"RunTimeTicks\":60000000000},\"PlayState\":{\"PositionTicks\":0,\"IsPaused\":false,\"PlayMethod\":\"DirectPlay\"}}"; done
    curl -s -X POST "http://127.0.0.1:$JF/qa/extra" -d "[$list]" >/dev/null
  }
  curl -s "http://127.0.0.1:$JF/qa/idle?on=0" >/dev/null
  extra 81.2.69.160 2.16.0.1
  for _ in $(seq 1 100); do [ "$(q "$M" "select count(*) from ip_locations where ip in ('81.2.69.160', '2.16.0.1')")" != 0 ] && break; sleep 0.1; done
  placed=$(q "$M" "select count(*) from ip_locations where ip in ('81.2.69.160', '2.16.0.1')")
  # What `cp new.mmdb old.mmdb` does to the file a running finstats has mapped: truncated, then rewritten.
  truncate -s 65536 "$live"
  extra 5.9.0.1 31.13.64.1 142.250.74.46 185.60.216.35
  sleep 4
  curl -s -o /dev/null -b "finstats_session=$TOKEN" "$BASE/api/security?days=0"
  if kill -0 "$FIN" 2>/dev/null && [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/status")" = 200 ]; then
    ok "finstats survives its place database being overwritten while it is open (places found before: $placed)"
  else bad "overwriting the place database in place killed finstats" "$(tail -3 "$M/finstats.log")"; FIN=""; fi
  curl -s -X POST "http://127.0.0.1:$JF/qa/extra" -d '[]' >/dev/null
  curl -s "http://127.0.0.1:$JF/qa/idle?on=1" >/dev/null
  stop
fi

exit $fail
