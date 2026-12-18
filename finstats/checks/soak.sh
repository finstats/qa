#!/usr/bin/env bash
# CPU, memory, threads and open files, measured from /proc while finstats does what it does all day: sitting idle,
# counting two plays, serving every page over and over, writing backups, imports and restores, holding a Jellyfin
# socket that keeps dying, and running its periodic scan over a big history. A leak shows as growth that does not
# stop once the work repeats; a spike as a second of CPU that nothing asked for.
#
# Ports 8611-8613 (see the map at the top of run.sh). Nothing here touches ./data.
APP=8611; JF=8612; JF_DYING=8613
# shellcheck source=solo.sh
source "$(dirname "${BASH_SOURCE[0]}")/solo.sh"

CLK=$(getconf CLK_TCK)
ticks()   { awk '{print $14 + $15}' "/proc/$FIN/stat" 2>/dev/null || echo 0; }   # user + system, in clock ticks
rss()     { awk '/^VmRSS/ {print $2}' "/proc/$FIN/status" 2>/dev/null || echo 0; }  # kB
threads() { awk '/^Threads/ {print $2}' "/proc/$FIN/status" 2>/dev/null || echo 0; }
fds()     { ls "/proc/$FIN/fd" 2>/dev/null | wc -l; }
deleted() { ls -l "/proc/$FIN/fd" 2>/dev/null | grep -c '(deleted)'; }
jf_asked() { curl -s "http://127.0.0.1:$1/qa/requests" | "$QA_TOOLS/qa-check" requests; }
# watch <seconds> → "average max" CPU over the window, in % of one core, the max over any one second.
watch_cpu() {
  local n="$1" first prev cur max=0 d
  first=$(ticks); prev=$first
  for _ in $(seq 1 "$n"); do sleep 1; cur=$(ticks); d=$(( (cur - prev) * 100 / CLK )); [ "$d" -gt "$max" ] && max=$d; prev=$cur; done
  echo "$(( (cur - first) * 1000 / CLK / n )) $max"   # the average in tenths of a percent
}
settle() { # until no task is running, then a little longer for the blocking pool's threads to time out
  for _ in $(seq 1 600); do api "$BASE/api/tasks" | grep -q '"state":"running"' || break; sleep 0.2; done
  sleep "${1:-12}"
}
mb() { echo $(( $1 / 1024 )); }

M="$T/soak"; fresh "$M"
mmdb=$(ls "$QA/.cache/geoip"/*.mmdb 2>/dev/null | tail -1)
[ -n "$mmdb" ] && { mkdir -p "$M/geoip"; cp "$mmdb" "$M/geoip/"; }
boot "$M" || { bad "finstats did not start"; exit 1; }
settle 15

# ---------------------------------------------------------------------------------------------------
section "sitting idle, nothing playing, the socket listening"
before=$(jf_asked "$JF"); r0=$(rss)
read -r avg max < <(watch_cpu 60)
after=$(jf_asked "$JF"); r1=$(rss)
asked=$(( ${after% *} - ${before% *} )); sessions=$(( ${after#* } - ${before#* } ))
[ "$avg" -le 10 ] && ok "a minute idle costs $(awk -v a="$avg" 'BEGIN{printf "%.1f", a/10}') % of a core on average" || bad "idle, finstats uses $(awk -v a="$avg" 'BEGIN{printf "%.1f", a/10}') % of a core"
[ "$max" -le 30 ] && ok "and its busiest second was $max %, so no spikes with nothing to do" || bad "a spike of $max % of a core in one second, with nothing playing and nothing asked" "$(tail -5 "$M/finstats.log")"
[ "$sessions" -le 5 ] && ok "Jellyfin was asked $asked times in the minute, $sessions of them for the sessions" || bad "idle, finstats asked Jellyfin for the sessions $sessions times in a minute" "all requests: $asked"
[ $((r1 - r0)) -le 2048 ] && ok "memory idle: $(mb "$r0") MB → $(mb "$r1") MB" || bad "memory grew by $(( (r1 - r0) / 1024 )) MB in a minute of doing nothing"

# ---------------------------------------------------------------------------------------------------
section "two people watching: a poll a second, and nothing else growing"
curl -s "http://127.0.0.1:$JF/qa/idle?on=0" >/dev/null
sleep 8
before=$(jf_asked "$JF"); r0=$(rss); f0=$(fds)
read -r avg max < <(watch_cpu 60)
after=$(jf_asked "$JF"); r1=$(rss); f1=$(fds)
sessions=$(( ${after#* } - ${before#* } ))
[ "$avg" -le 50 ] && ok "a minute of two plays costs $(awk -v a="$avg" 'BEGIN{printf "%.1f", a/10}') % of a core (busiest second $max %)" || bad "tracking two plays costs $(awk -v a="$avg" 'BEGIN{printf "%.1f", a/10}') % of a core" "busiest second: $max %"
[ "$max" -le 60 ] || bad "a spike of $max % of a core in one second while two plays were tracked"
{ [ "$sessions" -ge 40 ] && [ "$sessions" -le 75 ]; } && ok "$sessions reads of the sessions in the minute: one a second, as it should be" || bad "$sessions reads of the sessions in a minute of playing (one a second expected)"
[ $((r1 - r0)) -le 4096 ] && [ $((f1 - f0)) -le 2 ] && ok "memory $(mb "$r0") → $(mb "$r1") MB and open files $f0 → $f1 over the minute" || bad "a minute of playing grew memory by $(( (r1 - r0) / 1024 )) MB and open files by $((f1 - f0))"
curl -s "http://127.0.0.1:$JF/qa/idle?on=1" >/dev/null
settle 8

# ---------------------------------------------------------------------------------------------------
section "every page, over and over: memory levels off"
chapter=$(api "$BASE/api/recap?year=2025" | "$QA_TOOLS/qa-check" recap-chapter)
item=$(q "$M" "select id from items where type = 'Movie' limit 1"); series=$(q "$M" "select id from items where type = 'Series' limit 1")
person=$(q "$M" "select person_id from item_people limit 1"); lib=$(q "$M" "select id from libraries limit 1")
PAGES=( /api/summary /api/now-playing '/api/stats/overview?days=0' '/api/stats/overview?days=30' '/api/stats/top?kind=series&days=0' '/api/stats/top?kind=users&days=0'
  '/api/stats/heatmap?days=0' '/api/stats/playback?days=0' '/api/stats/insights?days=0' '/api/stats/files?days=0' '/api/stats/groups?days=0' /api/library/insights
  /api/library/recent '/api/activity?days=0&per_page=100' '/api/activity?days=0&per_page=100&page=5' /api/users "/api/users/$ALEX?days=0" "/api/users/$ALEX/shows"
  "/api/users/$ALEX/timeline" /api/libraries "/api/libraries/$lib?days=0" "/api/items/$item?days=0" "/api/items/$series?days=0" "/api/people/$person?days=0"
  '/api/search?q=the' '/api/search?q=rookry' '/api/recap?year=2025' '/api/recap?year=last12' /api/security /api/security/alerts /api/server /api/events /api/settings
  /api/permissions /api/tasks /api/backups /api/changelog /api/licenses /api/audit /api/keys /api/outbound /api/notifications "/api/img/item/$item" "/api/img/item/$item?kind=backdrop" )
[ -n "$chapter" ] && PAGES+=( "/api/recap/cards/$chapter?year=2025" '/api/recap/cards.zip?year=2025' )
# Two rounds to warm up (SQLite's page caches, the card cache, the allocator's pools), then six measured rounds of 15
# passes each: a leak grows in step with the work, noise does not. A quarter of a megabyte kept per dashboard load is
# 3.75 MB a round, and caught; the healthy build moves about half a megabyte in all.
round() { local n="$1"; for _ in $(seq 1 "$n"); do printf '%s\n' "${PAGES[@]}"; done | xargs -P 8 -I{} curl -s -o /dev/null -b "finstats_session=$TOKEN" "$BASE{}"; }
f0=$(fds); t0=$(threads)
round 5; round 5
samples=()
for n in 1 2 3 4 5 6; do round 15; sleep 1; samples+=("$(rss)"); done
settle 12; f1=$(fds); t1=$(threads)
growth=$(( ${samples[5]} - ${samples[0]} ))
line=$(for s in "${samples[@]}"; do printf '%s ' "$(mb "$s")"; done)
[ "$growth" -le 8192 ] && ok "six rounds of ${#PAGES[@]} pages × 15, 8 at a time, after two to warm up: memory by round (MB) $line(level)" || bad "memory grows with the same pages asked again: $line MB" "$((growth / 1024)) MB from the first measured round to the last"
[ $((f1 - f0)) -le 3 ] && ok "open files $f0 → $f1 after $(( ${#PAGES[@]} * 100 )) requests" || bad "open files grew $f0 → $f1 across the rounds" "$(ls -l "/proc/$FIN/fd" | tail -5)"
[ "$t1" -le $((t0 + 8)) ] && ok "threads $t0 → $t1 once the work is done" || bad "threads grew $t0 → $t1 and stayed"

# ---------------------------------------------------------------------------------------------------
section "the live channel, opened and let go thousands of times: nothing kept per connection"
# 2.3.0: a WebSocket per tab, each with a task of its own. A task or a seat that outlived its socket would grow with every
# reconnect. Two warm-up rounds, then six of 600 (a third closed politely, a third dropped without a word, a third walked
# away from mid-handshake), each subscribed to every topic before it goes.
churn() { BASE="$BASE" TOKEN="$TOKEN" node "$QA/checks/live-churn.mjs" "$1"; }
f0=$(fds); t0=$(threads)
churn 300 && churn 300 || bad "the live channel refused or failed connections while warming up"
samples=()
for n in 1 2 3 4 5 6; do churn 600 || bad "round $n: connections refused or failed"; sleep 1; samples+=("$(rss)"); done
sleep 3; f1=$(fds); t1=$(threads)
growth=$(( ${samples[5]} - ${samples[0]} ))
line=$(for s in "${samples[@]}"; do printf '%s ' "$(mb "$s")"; done)
[ "$growth" -le 4096 ] && ok "six rounds of 600 sockets: memory by round (MB) $line(level)" || bad "memory grows with every round of sockets: $line MB" "$((growth / 1024)) MB from the first measured round to the last"
[ $((f1 - f0)) -le 3 ] && ok "open files $f0 → $f1 after 4,200 sockets: every one let go" || bad "open files grew $f0 → $f1 across the rounds" "$(ls -l "/proc/$FIN/fd" | tail -5)"
[ "$t1" -le $((t0 + 8)) ] && ok "threads $t0 → $t1" || bad "threads grew $t0 → $t1 and stayed"

# ---------------------------------------------------------------------------------------------------
if BASE="$BASE" TOKEN="$TOKEN" node "$QA/checks/soak-browser.mjs" / /activity /users "/users/$ALEX" "/users/$ALEX/timeline" /libraries "/libraries/$lib" \
    "/items/$item" "/items/$series" "/people/$person" /playback /together /pipeline /server /security /recap /settings /changelog; then :; else fail=1; fi

# ---------------------------------------------------------------------------------------------------
section "backups, imports and restores, five times over: nothing kept that the last one used"
"$QA_TOOLS/qa-seed" bulk "$BASEDIR/finstats.db" 20000 "$T/soak.jsonl" soak >/dev/null
samples=(); fsamples=(); dels=0
for n in 1 2 3 4 5; do
  code -X POST "$BASE/api/backups" -H 'Content-Type: application/json' -d '{}' >/dev/null; wait_task backup 120 >/dev/null
  b=$(api "$BASE/api/backups" | "$QA_TOOLS/qa-check" backups first)
  code -X POST --data-binary @"$T/soak.jsonl" -H 'Content-Type: application/octet-stream' "$BASE/api/import/jellystat" >/dev/null; wait_task import 120 >/dev/null
  [ -n "$b" ] && { code -X POST "$BASE/api/backups/$b/restore" -H 'Content-Type: application/json' -d '{}' >/dev/null; wait_task restore 120 >/dev/null; code -X PUT -H "Content-Type: application/json" -d "{\"deleted\": true}" "$BASE/api/backups/$b" >/dev/null; }
  settle 2; samples+=("$(rss)"); fsamples+=("$(fds)"); d=$(deleted); [ "$d" -gt "$dels" ] && dels=$d
done
base=${samples[1]}; top=$base; for s in "${samples[@]:2}"; do [ "$s" -gt "$top" ] && top=$s; done
line=$(for s in "${samples[@]}"; do printf '%s ' "$(mb "$s")"; done)
[ $(( top - base )) -le 24576 ] && ok "memory after each cycle (MB) $line(levels off)" || bad "each backup, import and restore leaves memory behind: $line MB"
[ "${fsamples[4]}" -le $(( ${fsamples[0]} + 2 )) ] && ok "open files after each cycle: ${fsamples[*]}" || bad "open files grow with each cycle: ${fsamples[*]}" "$(ls -l "/proc/$FIN/fd" | tail -5)"
[ "$dels" = 0 ] && ok "no deleted file is held open (backup parts, the place database's private copy)" || bad "$dels deleted file(s) held open, which is disk that is never given back" "$(ls -l "/proc/$FIN/fd" | grep deleted | head -3)"
[ -z "$(panics "$M")" ] || bad "a panic during the cycles" "$(panics "$M")"
stop

# ---------------------------------------------------------------------------------------------------
section "a Jellyfin socket that dies every half second, for a minute"
PORT=$JF_DYING IDLE=1 SOCKET_DIE_MS=500 "$QA_TOOLS/qa-mock" jellyfin >"$T/mock-dying.log" 2>&1 & DYING=$!
for _ in $(seq 1 100); do curl -sf "http://127.0.0.1:$JF_DYING/System/Info/Public" >/dev/null && break; sleep 0.05; done
S="$T/dying"; fresh "$S"; q "$S" "UPDATE settings SET value = 'http://127.0.0.1:$JF_DYING' WHERE key = 'jellyfin_url'"
boot "$S" RUST_LOG=info,finstats::socket=debug || bad "finstats did not start against a dying socket"
sleep 20; r0=$(rss); f0=$(fds); t0=$(threads)
read -r avg max < <(watch_cpu 60)
r1=$(rss); f1=$(fds); t1=$(threads)
reconnects=$(grep -c 'socket: connecting' "$S/finstats.log")
{ [ $((r1 - r0)) -le 4096 ] && [ $((f1 - f0)) -le 2 ] && [ "$t1" -le $((t0 + 4)) ]; } && ok "memory $(mb "$r0") → $(mb "$r1") MB, open files $f0 → $f1, threads $t0 → $t1 over a minute of reconnecting ($reconnects log lines about it)" \
  || bad "a socket that keeps dying leaks: memory $(mb "$r0") → $(mb "$r1") MB, open files $f0 → $f1, threads $t0 → $t1"
[ "$avg" -le 50 ] && ok "and reconnecting costs $(awk -v a="$avg" 'BEGIN{printf "%.1f", a/10}') % of a core (busiest second $max %), so it backs off" || bad "reconnecting to a dying socket costs $(awk -v a="$avg" 'BEGIN{printf "%.1f", a/10}') % of a core" "busiest second $max %"
stop; kill "$DYING" 2>/dev/null

# ---------------------------------------------------------------------------------------------------
section "the periodic work on a big history: how long it takes, and whether writes wait on it"
B="$T/big"; fresh "$B"; [ -n "$mmdb" ] && { mkdir -p "$B/geoip"; cp "$mmdb" "$B/geoip/"; }
boot "$B"; import_bulk >/dev/null; wait_task import 300 >/dev/null; settle 3
c0=$(ticks); t_start=$(ms)
[ "$(code -X POST "$BASE/api/tasks/sync_events/run" -H 'Content-Type: application/json' -d '{}')" = 202 ] || bad "the events read did not start"
worst=0; writes=0
while [ "$(task sync_events | cut -d' ' -f1)" = running ] || [ "$writes" -lt 20 ]; do
  w0=$(ms); c=$(code -X PUT "$BASE/api/settings" -H 'Content-Type: application/json' -d "{\"min_play_s\": $((writes % 2))}"); w=$(( $(ms) - w0 )); writes=$((writes + 1))
  [ "$c" = 200 ] || bad "a write during the scan answered $c"
  [ "$w" -gt "$worst" ] && worst=$w
  sleep 0.1
done
sleep 2   # the security scan runs after the read itself
spent=$(( ($(ticks) - c0) * 1000 / CLK )); took=$(( $(ms) - t_start ))
[ "$worst" -le 2000 ] && ok "$writes writes while the 15-minute read and its security scan ran over $(plays "$B") plays: the slowest waited $worst ms" || bad "a write waited $worst ms behind the periodic work"
ok "the periodic read and scan: $((took / 1000)) s, $((spent / 1000)).$(( (spent % 1000) / 100 )) s of CPU"
[ "$spent" -le 20000 ] || bad "the periodic work costs $((spent / 1000)) s of CPU every 15 minutes on $(plays "$B") plays"
[ -z "$(panics "$B")" ] || bad "a panic during the periodic work" "$(panics "$B")"
stop

exit $fail
