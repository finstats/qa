#!/usr/bin/env bash
# How many people can watch at once before finstats cannot keep up? A ladder of crowds (each a different person on a
# different device, all playing at the same time) served by the pretend Jellyfin, and at every rung: how long until
# every stream is a play in the database, finstats' CPU and memory while it gets there and once it is steady, whether it
# still reads the sessions once a second, how long three pages take, the database's size, and how long it takes to
# close every play when they all stop. One JSON line per rung goes to qa/logs/capacity-<stamp>.jsonl.
#
#   bash qa/checks/capacity.sh                   the whole ladder, stopping at the first rung it cannot hold
#   CAP_LEVELS="10 1000" bash qa/checks/capacity.sh
#
# Ports 8641-8642. Not part of a full run: it is a measurement, and at its top it takes the machine.
APP=8641; JF=8642; MOCK_ENV="SOCKET_OFF=1"
# shellcheck source=solo.sh
source "$(dirname "${BASH_SOURCE[0]}")/solo.sh"

CLK=$(getconf CLK_TCK)
ticks() { awk '{print $14 + $15}' "/proc/$FIN/stat" 2>/dev/null || echo 0; }
rss()   { awk '/^VmRSS/ {print int($2 / 1024)}' "/proc/$FIN/status" 2>/dev/null || echo 0; }
alive() { [ -n "$FIN" ] && kill -0 "$FIN" 2>/dev/null; }
active() { sqlite3 -readonly "$C/finstats.db" "PRAGMA busy_timeout = 2000; SELECT count(*) FROM playbacks WHERE active = 1" 2>/dev/null | tail -1; }
lat() { curl -s -o /dev/null -m 120 -w '%{time_total}' -b "finstats_session=$TOKEN" "$BASE$1" | awk '{printf "%d", $1 * 1000}'; }
crowd() { curl -s -X POST "http://127.0.0.1:$JF/qa/crowd" -d "{\"n\": $1, \"items\": [$ITEMS]}" >/dev/null; }
# gaps <since ms> → "median max" seconds between finstats' reads of the sessions since then.
gaps() { curl -s "http://127.0.0.1:$JF/qa/crowd-reads?since=$1" | "$QA_TOOLS/qa-check" gaps; }
# over <seconds> <label>: CPU (% of one core, average and busiest second) and the most memory, while waiting on
# `until_cond` (a function that answers 0 when done). Prints "seconds avg_cpu max_cpu max_rss done".
over() {
  local limit="$1" t0 c0 prev cur d max=0 top=0 r done=no
  t0=$(ms); c0=$(ticks); prev=$c0
  while [ $(( $(ms) - t0 )) -lt $((limit * 1000)) ]; do
    alive || break
    if until_cond; then done=yes; break; fi
    sleep 0.5
    cur=$(ticks); d=$(( (cur - prev) * 200 / CLK )); prev=$cur; [ "$d" -gt "$max" ] && max=$d
    r=$(rss); [ "$r" -gt "$top" ] && top=$r
  done
  local secs=$(( ( $(ms) - t0 ) )); [ "$secs" -lt 1 ] && secs=1
  echo "$(awk -v s="$secs" 'BEGIN{printf "%.1f", s/1000}') $(awk -v t="$(( $(ticks) - c0 ))" -v k="$CLK" -v s="$secs" 'BEGIN{printf "%.1f", t / k * 100000 / s}') $max $top $done"
}

# What the pretend Jellyfin plays, named as a Jellyfin names it: the seed keeps each id with its server in front (2.5.0).
ITEMS=$(q "$BASEDIR" "select group_concat('\"' || substr(id, instr(id, ':') + 1) || '\"') from (select id from items where type = 'Movie' and removed = 0 limit 50)")
STAMP=$(date +%Y%m%d-%H%M%S); OUT="$QA/logs/capacity-$STAMP.jsonl"; mkdir -p "$QA/logs"; : >"$OUT"
C="$T/cap"; fresh "$C"
boot "$C" || { bad "finstats did not start"; exit 1; }
for _ in $(seq 1 300); do api "$BASE/api/tasks" | grep -q '"state":"running"' || break; sleep 0.2; done; sleep 3
section "the ladder: $(nproc) CPU threads, $(awk '/MemTotal/ {print int($2/1048576)}' /proc/meminfo) GB of memory, finstats $VERSION; results in ${OUT#"$ROOT"/}"
printf '  %8s %8s %8s %9s %9s %9s %11s %9s %9s %9s %8s %8s\n' streams ramp_s ramp_cpu steady_cpu peak_mb read_gap now_play_ms summary_ms stats_ms stop_s db_mb errors

for N in ${CAP_LEVELS:-10 100 1000 5000 10000 25000 50000 100000 250000 500000 1000000}; do
  alive || { bad "finstats is gone before $N"; break; }
  log0=$(wc -l <"$C/finstats.log"); idle_rss=$(rss)
  posted=$(ms); crowd "$N"
  # Measured from finstats' first read after the crowd appeared: with nothing playing and no socket it looks only every
  # few seconds, and how soon it notices is its idle pace, not its capacity.
  until [ "$(curl -s "http://127.0.0.1:$JF/qa/crowd-reads?since=$posted" | "$QA_TOOLS/qa-check" count)" -gt 0 ] || ! alive; do sleep 0.2; done
  noticed=$(awk -v a="$(ms)" -v b="$posted" 'BEGIN{printf "%.1f", (a-b)/1000}')
  until_cond() { [ "$(active)" -ge "$N" ] 2>/dev/null; }
  read -r ramp_s ramp_cpu ramp_max ramp_rss reached < <(over "${CAP_RAMP_S:-240}")
  got=$(active)
  since=$(ms)
  until_cond() { return 1; }
  read -r _ steady_cpu steady_max steady_rss _ < <(over 30)
  read -r gap_med gap_max reads < <(gaps "$since")
  # CAP_SKIP_NOW_PLAYING=n: above n streams, do not ask for now-playing, to measure the collector's own ceiling once
  # that page is known to be the first thing to fall over.
  if [ -n "${CAP_SKIP_NOW_PLAYING:-}" ] && [ "$N" -gt "$CAP_SKIP_NOW_PLAYING" ]; then np=skipped; else np=$(lat /api/now-playing); fi
  sm=$(lat /api/summary); st=$(lat '/api/stats/overview?days=0')
  db=$(( ( $(stat -c%s "$C/finstats.db") + $(stat -c%s "$C/finstats.db-wal" 2>/dev/null || echo 0) ) / 1048576 ))
  crowd 0
  until_cond() { [ "$(active)" = 0 ]; }
  read -r stop_s stop_cpu _ stop_rss stopped < <(over "${CAP_STOP_S:-240}")
  errs=$(tail -n +"$((log0 + 1))" "$C/finstats.log" | grep -cE 'ERROR|WARN')
  first_err=$(tail -n +"$((log0 + 1))" "$C/finstats.log" | grep -E 'ERROR|WARN' | head -1 | cut -c1-200)
  peak=$(( ramp_rss > steady_rss ? ramp_rss : steady_rss )); peak=$(( stop_rss > peak ? stop_rss : peak ))
  printf '  %8s %8s %7s%% %8s%% %9s %9s %11s %10s %9s %9s %8s %8s\n' "$N" "$ramp_s" "$ramp_cpu" "$steady_cpu" "$peak" "$gap_med/$gap_max" "$np" "$sm" "$st" "$stop_s" "$db" "$errs"
  "$QA_TOOLS/qa-check" record \
    "streams=$N" "reached=$got" "noticed_s=$noticed" "ramp_s=$ramp_s" "ramp_cpu_pct=$ramp_cpu" "ramp_cpu_max_pct=$ramp_max" \
    "steady_cpu_pct=$steady_cpu" "steady_cpu_max_pct=$steady_max" "idle_rss_mb=$idle_rss" "peak_rss_mb=$peak" \
    "read_gap_median_s=$gap_med" "read_gap_max_s=$gap_max" "reads_in_30s=$reads" "now_playing_ms=$np" "summary_ms=$sm" "overview_ms=$st" \
    "stop_s=$stop_s" "stop_cpu_pct=$stop_cpu" "stopped=$stopped" "db_mb=$db" "errors=$errs" "first_error=$first_err" \
    "alive=$(alive && echo yes || echo no)" >>"$OUT"
  if ! alive; then bad "finstats died at $N streams" "$(tail -3 "$C/finstats.log")"; break; fi
  if [ "$reached" != yes ] || [ "$stopped" != yes ] || awk -v g="$gap_med" 'BEGIN{exit !(g == "-" || g > 3)}'; then
    ok "the first rung it could not hold: $N streams (recorded $got; reads every ${gap_med}s; closing them took ${stop_s}s)"
    break
  fi
done
stop
echo "  results: ${OUT#"$ROOT"/}"
exit $fail
