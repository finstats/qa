#!/usr/bin/env bash
# How big a history, and how many people using it at once? Two ladders, measured on the disk (not /tmp, which is memory
# here and would flatter every write):
#
#   people   1, 10, 100, 500, 1,000 using the web app at once on the generated seed: requests a second, latency, failures
#   history  the seed's plays copied, shifted in time and spread over more people, up to 100,000, 1,000,000, 5,000,000
#            and 10,000,000 plays; at each: the time a restart takes to answer, memory, 14 pages cold and warm, 50 people
#            at once, and 1,000 streams started and stopped on top of it
#
# One JSON line per measurement to qa/logs/capacity-history-<stamp>.jsonl. Ports 8651-8652. Not part of a full run.
APP=8651; JF=8652; MOCK_ENV="SOCKET_OFF=1"
QA_DIR="$(builtin cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export TMPDIR="$QA_DIR/.cache/capacity-tmp"; rm -rf "$TMPDIR"; mkdir -p "$TMPDIR"
# shellcheck source=solo.sh
source "$(dirname "${BASH_SOURCE[0]}")/solo.sh"

CLK=$(getconf CLK_TCK)
ticks() { awk '{print $14 + $15}' "/proc/$FIN/stat" 2>/dev/null || echo 0; }
rss()   { awk '/^VmRSS/ {print int($2 / 1024)}' "/proc/$FIN/status" 2>/dev/null || echo 0; }
hwm()   { awk '/^VmHWM/ {print int($2 / 1024)}' "/proc/$FIN/status" 2>/dev/null || echo 0; }
lat()   { curl -s -o /dev/null -m 300 -w '%{http_code} %{time_total}' -b "finstats_session=$TOKEN" "$BASE$1" | awk '{printf "%s:%d", $1, $2 * 1000}'; }
active() { sqlite3 -readonly "$1/finstats.db" "PRAGMA busy_timeout = 5000; SELECT count(*) FROM playbacks WHERE active = 1" 2>/dev/null | tail -1; }
emit()  { printf '%s' "$1" | "$QA_TOOLS/qa-check" compact >>"$OUT"; }
cpu_pct() { awk -v t="$1" -v k="$CLK" -v ms="$2" 'BEGIN{printf "%.1f", t / k * 100000 / (ms > 0 ? ms : 1)}'; }
STAMP=$(date +%Y%m%d-%H%M%S); OUT="$QA/logs/capacity-history-$STAMP.jsonl"; mkdir -p "$QA/logs"; : >"$OUT"
# What the pretend Jellyfin plays, named as a Jellyfin names it: the seed keeps each id with its server in front (2.5.0).
ITEMS=$(q "$BASEDIR" "select group_concat('\"' || substr(id, instr(id, ':') + 1) || '\"') from (select id from items where type = 'Movie' and removed = 0 limit 50)")
# HIST_DIR: go on from a history kept earlier (qa/.cache/capacity-hold) instead of growing from the seed; HIST_ROUND0 is how
# many rounds it already holds, so new rounds get people of their own. It is given this run's session and never reads the
# library, like the base copy. Written, not updated: a folder copied from the seed has neither row, and an UPDATE of
# nothing left finstats in its setup wizard, collecting nothing.
if [ -n "${HIST_DIR:-}" ]; then
  H="$HIST_DIR"; now=$(date +%s)
  q "$H" "INSERT OR REPLACE INTO sessions(token_hash, user_id, user_name, is_admin, created_at, expires_at, ip, user_agent) VALUES ('$(sha "$TOKEN")', '$ALEX', 'alex', 1, $now, $((now + 86400 * 30)), NULL, NULL);
          INSERT OR REPLACE INTO settings(key, value) VALUES ('library_synced_at', '$((now + 10 * 365 * 86400))'), ('jellyfin_url', 'http://127.0.0.1:$JF');" || exit 1
else
  H="$T/hist"; fresh "$H"
fi
DASH=( /api/summary /api/now-playing '/api/stats/overview?days=30' '/api/stats/top?kind=series&days=30' '/api/stats/top?kind=movies&days=30' '/api/stats/heatmap?days=30' /api/library/recent '/api/activity?days=30&per_page=25' )
people() { # n seconds → the load line, with finstats' CPU and memory while it ran
  local c0 t0 line; c0=$(ticks); t0=$(ms)
  line=$("$QA_TOOLS/qa-load" http "$BASE" "$TOKEN" "$1" "$2" "${DASH[@]}")
  echo "$line" | "$QA_TOOLS/qa-check" extend "cpu_pct=$(cpu_pct $(( $(ticks) - c0 )) $(( $(ms) - t0 )))" "rss_mb=$(rss)"
}

# ---------------------------------------------------------------------------------------------------
if [ -n "${WEB_LEVELS-x}" ]; then
section "people using the web app at once, on the generated seed ($(plays "$H") plays)"
boot "$H"; sleep 5
printf '  %7s %9s %8s %8s %8s %8s %7s %7s %7s\n' people requests per_s p50_ms p95_ms p99_ms failed cpu% rss_mb
for n in ${WEB_LEVELS:-1 10 100 500 1000}; do
  r=$(people "$n" 20)
  echo "$r" | "$QA_TOOLS/qa-check" load-row
  emit "{\"ladder\":\"people\",\"history\":$(plays "$H"),\"load\":$r}"
done
stop
fi

# ---------------------------------------------------------------------------------------------------
section "a history of millions of plays"
COLS=$(q "$H" "select group_concat(name, ',') from pragma_table_info('playbacks') where name not in ('id')")
# Every copy: another person (the round in the id and the name), no import id, no group, 37 days further back per round.
copy_sql() { # round, how many
  local sel; sel=$(echo "$COLS" | tr ',' '\n' | sed \
    -e "s/^user_id$/user_id || '-r$1'/" -e "s/^user_name$/user_name || ' $1'/" -e "s/^source_id$/NULL/" -e "s/^group_id$/NULL/" \
    -e "s/^started_at$/started_at - $1 * 3196800/" -e "s/^ended_at$/ended_at - $1 * 3196800/" -e "s/^active$/0/" | paste -sd,)
  echo "INSERT INTO playbacks($COLS) SELECT $sel FROM playbacks ORDER BY id LIMIT $2;"
}
round=${HIST_ROUND0:-0}
printf '  %10s %8s %8s %9s %8s %8s %9s %9s %9s %9s\n' plays grow_s db_mb restart_s idle_mb peak_mb pages_max web_p95 stream_up stream_dn
for target in ${HIST_LEVELS-100000 1000000 5000000 10000000}; do   # empty = none (":-" would read empty as unset)
  t0=$(ms)
  while [ "$(plays "$H")" -lt "$target" ]; do
    round=$((round + 1)); have=$(plays "$H"); want=$(( target - have )); [ "$want" -gt "$have" ] && want=$have
    # A cache big enough to hold the round's changed pages until it commits. With SQLite's default 2 MB, copying five million
    # plays into a table with nine indexes pushed the same index pages out to the journal and wrote them again and again:
    # 180 GB written for a 6 GB journal, and the copy bound by the disk.
    sqlite3 "$H/finstats.db" "PRAGMA journal_mode = WAL; PRAGMA cache_size = -4000000; $(copy_sql "$round" "$want")" >/dev/null || { bad "growing the history failed at round $round"; break 2; }
  done
  sqlite3 "$H/finstats.db" "PRAGMA wal_checkpoint(TRUNCATE); ANALYZE;" >/dev/null
  grow_s=$(( ($(ms) - t0) / 1000 ))
  db_mb=$(( $(stat -c%s "$H/finstats.db") / 1048576 ))
  people_n=$(q "$H" "select count(distinct user_id) from playbacks")

  t0=$(ms); c0=0; BOOT_WAIT_S=1800 boot "$H" || { bad "finstats did not start on $target plays within half an hour" "$(tail -3 "$H/finstats.log")"; break; }
  restart_ms=$(( $(ms) - t0 )); sleep 2; idle_mb=$(rss)
  # 14 pages, the first time (cold: nothing in SQLite's cache) and again (warm).
  PAGES=( /api/summary '/api/stats/overview?days=30' '/api/stats/overview?days=0' '/api/stats/top?kind=series&days=0' '/api/stats/top?kind=users&days=0'
    '/api/stats/heatmap?days=0' '/api/stats/insights?days=0' '/api/activity?days=0&per_page=25' '/api/activity?days=0&per_page=25&page=2000'
    /api/users "/api/users/$ALEX?days=0" "/api/items/$(q "$H" "select item_id from playbacks group by item_id order by count(*) desc limit 1")?days=0"
    /api/library/insights '/api/recap?year=2025' )
  cold=(); warm=()
  for p in "${PAGES[@]}"; do cold+=("$(lat "$p")"); done
  for p in "${PAGES[@]}"; do warm+=("$(lat "$p")"); done
  pages_max=0; slowest=""; for i in "${!warm[@]}"; do v=${warm[$i]#*:}; [ "$v" -gt "$pages_max" ] && { pages_max=$v; slowest=${PAGES[$i]}; }; done
  web=$(people 50 20)
  # 1,000 streams on top of it: the per-play work (the resume lookup on start, group detection per title on stop)
  # reads this history.
  curl -s -X POST "http://127.0.0.1:$JF/qa/crowd" -d "{\"n\": 1000, \"items\": [$ITEMS]}" >/dev/null
  s0=$(ms); for _ in $(seq 1 1200); do [ "$(active "$H")" -ge 1000 ] 2>/dev/null && break; sleep 0.25; done; up_s=$(awk -v a="$(ms)" -v b="$s0" 'BEGIN{printf "%.1f", (a-b)/1000}')
  sleep 5
  curl -s -X POST "http://127.0.0.1:$JF/qa/crowd" -d '{"n": 0}' >/dev/null
  s0=$(ms); for _ in $(seq 1 2400); do [ "$(active "$H")" = 0 ] && break; sleep 0.25; done; dn_s=$(awk -v a="$(ms)" -v b="$s0" 'BEGIN{printf "%.1f", (a-b)/1000}')
  peak_mb=$(hwm); p95=$(echo "$web" | "$QA_TOOLS/qa-check" json p95_ms)
  printf '  %10s %8s %8s %9s %8s %8s %9s %9s %9s %9s\n' "$(plays "$H")" "$grow_s" "$db_mb" "$(awk -v m="$restart_ms" 'BEGIN{printf "%.1f", m/1000}')" "$idle_mb" "$peak_mb" "$pages_max" "$p95" "$up_s" "$dn_s"
  pj=$(for i in "${!PAGES[@]}"; do printf '{"page":"%s","cold":"%s","warm":"%s"},' "${PAGES[$i]}" "${cold[$i]}" "${warm[$i]}"; done | sed 's/,$//')
  emit "{\"ladder\":\"history\",\"plays\":$(plays "$H"),\"people\":$people_n,\"grow_s\":$grow_s,\"db_mb\":$db_mb,\"restart_ms\":$restart_ms,\"idle_rss_mb\":$idle_mb,\"peak_rss_mb\":$peak_mb,\"slowest_page\":\"$slowest\",\"slowest_page_ms\":$pages_max,\"pages\":[$pj],\"web_50\":$web,\"streams_1000_up_s\":$up_s,\"streams_1000_down_s\":$dn_s,\"errors\":$(grep -cE 'ERROR|WARN' "$H/finstats.log")}"
  stop
done
echo "  results: ${OUT#"$ROOT"/}"
rm -rf "$TMPDIR"
exit $fail
