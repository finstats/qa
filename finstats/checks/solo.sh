# What the stages that run finstats on their own share (torture.sh, soak.sh): a pretend Jellyfin that starts idle,
# one migrated copy of the generated seed with an administrator's session in it (BASEDIR; `fresh <dir>` copies it),
# a large Jellystat file, and start / boot / kill9 / stop / api / code / task / wait_task around one finstats ($FIN).
#
# The sourcing stage sets APP and JF, its two ports (see the map at the top of run.sh), and may set N_BULK.
: "${APP:?set APP before sourcing solo.sh}" "${JF:?set JF before sourcing solo.sh}"
set -u
ROOT="$(builtin cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
QA="$ROOT/qa"
QA_TOOLS="${QA_TOOLS:-$QA/tool/target/release}"   # the suite's Rust tools, which run.sh builds
BIN="${QA_BIN:-$ROOT/target/release/finstats}"
SEED="$QA/.cache/seed/data"
BASE="http://127.0.0.1:$APP"
N_BULK="${N_BULK:-120000}"
T="$(mktemp -d)"; FIN=""; MOCK=""
cleanup() { [ -n "$FIN" ] && kill -9 "$FIN" 2>/dev/null; [ -n "$MOCK" ] && kill "$MOCK" 2>/dev/null; chmod -R u+w "$T" 2>/dev/null; rm -rf "$T"; }
trap cleanup EXIT
fail=0
ok()  { printf '  \033[32m✓\033[0m %s\n' "$*"; }
bad() { printf '  \033[31m✗\033[0m %s\n' "$1"; shift; for l in "$@"; do printf '      %s\n' "$l"; done; fail=1; }
section() { printf '\n%s\n' "$*"; }
sha() { printf %s "$1" | sha256sum | cut -d' ' -f1; }
ms() { echo $(( $(date +%s%N) / 1000000 )); }
q() { sqlite3 "$1/finstats.db" "$2"; }
plays() { q "$1" 'select count(*) from playbacks'; }
integrity() { [ "$(sqlite3 "$1/finstats.db" 'PRAGMA integrity_check; PRAGMA foreign_key_check;' 2>&1)" = ok ]; }
TOKEN="qa-solo-admin-$RANDOM$RANDOM"; ALEX="1:$(printf %s ualex | md5sum | cut -d' ' -f1)"
VERSION="$("$BIN" --version | cut -d' ' -f2)"

for p in $APP $JF; do (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null && { echo "port $p is in use"; exit 1; }; done
[ -f "$SEED/finstats.db" ] || { echo "no generated seed: run qa/run.sh --fresh api once"; exit 1; }

# ---- the pretend Jellyfin, and one base copy of the seed, migrated, that every scenario copies
# Idle: nobody is watching, so the number of plays in each copy is exactly what the scenario put there.
# MOCK_ENV: more switches for the pretend Jellyfin, e.g. "SOCKET_OFF=1".
# shellcheck disable=SC2086
env PORT="$JF" IDLE=1 ${MOCK_ENV:-} "$QA_TOOLS/qa-mock" jellyfin >"$T/mock.log" 2>&1 & MOCK=$!
for _ in $(seq 1 100); do curl -sf "http://127.0.0.1:$JF/System/Info/Public" >/dev/null && break; sleep 0.05; done
# The library counts as read ten years from now, so no stage here ever reads it: the pretend Jellyfin has no libraries and
# reports a scan that finished 57 minutes before every request, so an hour into a long stage finstats would follow that
# scan, find an empty library where the seed holds one, and (rightly) refuse and halt (seen on the 10,000,000-play rung).
BASEDIR="$T/base"; cp -r "$SEED" "$BASEDIR"; now=$(date +%s)
sqlite3 "$BASEDIR/finstats.db" "
  INSERT OR REPLACE INTO settings(key, value) VALUES ('jellyfin_url', 'http://127.0.0.1:$JF'), ('jellyfin_api_key', 'qa-secret-api-key'), ('library_synced_at', '$((now + 10 * 365 * 86400))'),
    ('settings', '{\"allow_user_login\": true, \"public_ip_lookup\": false, \"backup_every_d\": 0}');
  INSERT INTO users(id, name, is_admin, updated_at) VALUES ('$ALEX', 'alex', 1, $now) ON CONFLICT(id) DO UPDATE SET is_admin = 1;
  INSERT OR REPLACE INTO sessions(token_hash, user_id, user_name, is_admin, created_at, expires_at, ip, user_agent) VALUES ('$(sha "$TOKEN")', '$ALEX', 'alex', 1, $now, $((now + 86400 * 30)), NULL, NULL);" || exit 1
FINSTATS_SKIP_PREUPDATE_BACKUP=1 FINSTATS_DATA_DIR="$BASEDIR" "$BIN" relink >/dev/null 2>&1 || { echo "the base copy did not migrate"; exit 1; }
# An update that forgets the last library read (2.2.0, 2.4.0) must not undo the stamp above.
sqlite3 "$BASEDIR/finstats.db" "INSERT OR REPLACE INTO settings(key, value) VALUES ('library_synced_at', '$((now + 10 * 365 * 86400))')" || exit 1
rm -rf "$BASEDIR/pre-update-backups"
P0=$(plays "$BASEDIR")
BULK="$QA/.cache/bulk-$N_BULK.jsonl"
[ "$BULK" -nt "$SEED/finstats.db" ] || "$QA_TOOLS/qa-seed" bulk "$BASEDIR/finstats.db" "$N_BULK" "$BULK" >/dev/null || exit 1
EPISODES=$(q "$BASEDIR" "select group_concat(id) from (select id from items where type = 'Episode' and path is not null limit 9)")
fresh() { rm -rf "$1"; cp -r "$BASEDIR" "$1"; }

# boot <dir> [VAR=value ...]: start finstats and wait until it answers. LIMIT_KB=n caps the size of any file it
# writes (RLIMIT_FSIZE, with SIGXFSZ ignored so a write past it fails the way a full disk does). The log goes
# through a pipe, which the cap does not reach, so the log survives what it is recording.
start() {
  local d="$1"; shift
  ( if [ -n "${LIMIT_KB:-}" ]; then trap '' XFSZ; ulimit -f "$LIMIT_KB"; fi
    exec env FINSTATS_DATA_DIR="$d" FINSTATS_BIND="127.0.0.1:$APP" TZ=Europe/London "$@" "$BIN" ) > >(sed -u 's/\x1b\[[0-9;]*m//g' >>"$d/finstats.log") 2>&1 &
  FIN=$!
}
boot() {
  start "$@"
  # BOOT_WAIT_S: how long a start may take before it counts as failed (60 s; a history of millions takes longer).
  for _ in $(seq 1 $(( ${BOOT_WAIT_S:-60} * 20 ))); do curl -sf "$BASE/api/status" >/dev/null && return 0; kill -0 "$FIN" 2>/dev/null || { wait "$FIN" 2>/dev/null; FIN=""; return 1; }; sleep 0.05; done
  kill9; return 1   # never leave one running that the next start would collide with
}
kill9() { [ -n "$FIN" ] && { kill -9 "$FIN" 2>/dev/null; wait "$FIN" 2>/dev/null; }; FIN=""; sleep 0.1; }
stop()  { [ -n "$FIN" ] && { kill "$FIN" 2>/dev/null; wait "$FIN" 2>/dev/null; }; FIN=""; }
api()   { curl -s -b "finstats_session=$TOKEN" -H "Origin: $BASE" "$@"; }
code()  { curl -s -o /dev/null -w '%{http_code}' -b "finstats_session=$TOKEN" -H "Origin: $BASE" "$@"; }
task()  { api "$BASE/api/tasks" | "$QA_TOOLS/qa-check" task "$1"; }
wait_task() { local s; for _ in $(seq 1 $(( ${2:-120} * 10 ))); do s=$(task "$1"); case "$s" in running*) sleep 0.1 ;; *) echo "$s"; return ;; esac; done; echo "timeout"; }
import_bulk() { code -X POST --data-binary @"$BULK" -H 'Content-Type: application/octet-stream' "$BASE/api/import/jellystat"; }
panics() { grep -hE 'panicked|SIGSEGV|SIGBUS' "$1/finstats.log" 2>/dev/null | grep -v 'was cancelled' | head -3; }
