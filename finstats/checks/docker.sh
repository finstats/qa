#!/usr/bin/env bash
# The published image, the way strangers run it. Usage: docker.sh <repo root>
# Born from 1.0.0: on a fresh machine Docker creates ./data as root, the container ran as uid 1000,
# and finstats died with "unable to open database file". It never showed here because the developer's
# data folder already belonged to uid 1000. Test on folders Docker creates, not on ones that exist.
set -uo pipefail
QA_TOOLS="${QA_TOOLS:-$1/qa/tool/target/release}"   # the suite's Rust tools: qa-check reads the heatmap
PORT="${QA_DOCKER_PORT:-8590}"; BOX="fs-qa-$PORT"   # the container and the image are named by the port: another checkout may be at the same stage
ROOT="$1"; IMG="finstats:qa-image-$PORT"; V="$(mktemp -d)"; fail=0   # clear of the live transport, which uses 8291-8322 at the same time
ok()  { printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad() { printf '  \033[31m✗\033[0m %s\n' "$1"; [ -n "${2:-}" ] && printf '%s\n' "$2" | sed 's/^/      /' | head -12; fail=1; }
cleanup() { docker rm -f "$BOX" >/dev/null 2>&1; docker run --rm -v "$V:/v" alpine:3.22 sh -c 'rm -rf /v/*' >/dev/null 2>&1; rm -rf "$V"; docker rmi -f "$IMG" >/dev/null 2>&1; }
trap cleanup EXIT
command -v docker >/dev/null || { echo "  docker is not installed; skipping"; exit 0; }

# While FinUI and FinMotion are patched to the checkouts beside this one, `docker build` alone cannot see them; local-image.sh
# hands them over, and is plain `docker build` again when they are not.
# The image proper (the Dockerfile's last stage, `image`) is made anew every time: out of the cache it would hold the Alpine packages of the
# day that layer was first built, where a build anywhere else takes today's, which is what is looked at below.
build() { "$ROOT/qa/local-image.sh" "$IMG" --no-cache-filter image; }
out=$(build 2>&1) && ok "the image builds" || { bad "the image builds" "$(tail -12 <<< "$out")"; exit 1; }

up() { # extra docker args… → waits for /api/status; prints the uid:gid finstats runs as
  docker rm -f "$BOX" >/dev/null 2>&1; docker run -d --name "$BOX" -p 127.0.0.1:$PORT:8080 "$@" "$IMG" >/dev/null || return 1
  for _ in $(seq 1 60); do curl -sf "http://127.0.0.1:$PORT/api/status" >/dev/null && break; sleep 0.25; done
  curl -sf "http://127.0.0.1:$PORT/api/status" >/dev/null || { docker logs "$BOX" 2>&1 | tail -8; return 1; }
  docker exec "$BOX" stat -c %u:%g /proc/1
}
owner() { docker run --rm -v "$1:/d" alpine:3.22 stat -c %u:%g /d/finstats.db; }

who=$(up -v "$V/fresh:/data") && [ "$who" = 1000:1000 ] && [ "$(owner "$V/fresh")" = 1000:1000 ] && ok "a data folder Docker creates as root: finstats starts, as 1000:1000, and owns its database" || bad "a data folder Docker creates as root" "$who"
who=$(up -v "$V/fresh:/data") && [ "$who" = 1000:1000 ] && ! docker logs "$BOX" 2>&1 | grep -q 'could not change' && ok "a restart on that folder is quiet" || bad "a restart on that folder" "$who"
who=$(up -e PUID=1234 -e PGID=1234 -v "$V/puid:/data") && [ "$who" = 1234:1234 ] && [ "$(owner "$V/puid")" = 1234:1234 ] && ok "PUID/PGID choose the user" || bad "PUID/PGID" "$who"
docker run --rm -v "$V:/v" alpine:3.22 sh -c 'mkdir -p /v/mine /v/roots && chown 1000:1000 /v/mine' >/dev/null
who=$(up --user 1000:1000 -v "$V/mine:/data") && [ "$who" = 1000:1000 ] && ok "--user with a folder that user owns" || bad "--user" "$who"
docker rm -f "$BOX" >/dev/null 2>&1
t0=$(date +%s); out=$(timeout 40 docker run --rm --user 1000:1000 -v "$V/roots:/data" "$IMG" 2>&1); code=$?; took=$(( $(date +%s) - t0 ))
[ $code -ne 0 ] && [ $took -le 5 ] && echo "$out" | grep -q 'cannot write to its data directory' && echo "$out" | grep -q 'chown -R 1000:1000' && ok "an unwritable folder fails at once ($took s) and says how to fix it" || bad "an unwritable folder must fail fast with the fix" "took ${took}s, exit $code: $out"
out=$(docker run --rm -e PUID=abc "$IMG" 2>&1); [ $? -ne 0 ] && echo "$out" | grep -q 'must be numbers' && ok "a nonsense PUID is refused" || bad "a nonsense PUID" "$out"
# Statistics "per day" and "hour of day" follow TZ: one play at 12:00 UTC must land in the right local hour.
tzdir="$V/tz"; mkdir -p "$tzdir"; cp -r "$ROOT/qa/.cache/seed/data" "$tzdir/data" 2>/dev/null
if [ -f "$tzdir/data/finstats.db" ]; then
  tok="tz$RANDOM$RANDOM"; hash=$(printf %s "$tok" | sha256sum | cut -d' ' -f1); alex="1:$(printf %s ualex | md5sum | cut -d' ' -f1)"; now=$(date +%s)
  sqlite3 "$tzdir/data/finstats.db" "INSERT OR REPLACE INTO settings(key,value) VALUES ('jellyfin_url','http://127.0.0.1:9'),('jellyfin_api_key','x'),('library_synced_at','$now'),('settings','{\"public_ip_lookup\": false, \"backup_every_d\": 0}');
    INSERT INTO users(id,name,is_admin,updated_at) VALUES ('$alex','alex',1,$now) ON CONFLICT(id) DO UPDATE SET is_admin=1; INSERT OR REPLACE INTO sessions(token_hash, user_id, user_name, is_admin, created_at, expires_at, ip, user_agent) VALUES ('$hash','$alex','alex',1,$now,$((now+3600)),NULL,NULL); DELETE FROM playbacks;
    INSERT INTO playbacks(source,user_id,user_name,item_id,item_name,item_type,started_at,ended_at,duration_s) VALUES ('live','$alex','alex','i1','Big Buck Bunny','Movie',strftime('%s','2026-01-14 12:00:00'),strftime('%s','2026-01-14 13:00:00'),3600);"
  up -e TZ=UTC -v "$tzdir/data:/data" >/dev/null
  # Somebody who has had the welcome, or every page would be that one.
  curl -s -o /dev/null -b "finstats_session=$tok" -X PUT "http://127.0.0.1:$PORT/api/me/welcomed" -H "Origin: http://127.0.0.1:$PORT"
  out=$(node "$ROOT/qa/checks/docker-pages.mjs" "http://127.0.0.1:$PORT" "$tok" 2>&1) && ok "signed in, its pages are drawn in both layouts ($out)" || bad "signed in, its pages are drawn in both layouts" "$out"
  got=""; due=""
  for tz in UTC Europe/Oslo Asia/Tokyo America/New_York America/Santiago; do
    up -e TZ=$tz -v "$tzdir/data:/data" >/dev/null
    got+="$(curl -s -b "finstats_session=$tok" "http://127.0.0.1:$PORT/api/stats/heatmap?days=0" | "$QA_TOOLS/qa-check" heatmap-hour) "
    # A job at 04:00 runs at 04:00 there: SQLite places the plays above, FinStats' own dates place the schedule.
    next=$(curl -s -b "finstats_session=$tok" -X PUT "http://127.0.0.1:$PORT/api/tasks/backup/triggers" -H "Origin: http://127.0.0.1:$PORT" -H 'content-type: application/json' -d '{"triggers":[{"type":"daily","at_min":240}]}' | grep -oE '"next_at":[0-9]+' | cut -d: -f2)
    due+="$(TZ=$tz date -d "@${next:-0}" +%H:%M) "
  done
  [ "$got" = "12 13 21 7 9 " ] && ok "hour-of-day follows TZ (12:00 UTC → 13 in Oslo, 21 in Tokyo, 7 in New York, 9 in Santiago)" || bad "hour-of-day must follow TZ" "got: $got"
  [ "$due" = "04:00 04:00 04:00 04:00 04:00 " ] && ok "a daily job runs at its hour in every one of those zones" || bad "a daily job must run at its hour in TZ" "due: $due"
else echo "  (no generated demo data yet: run qa/run.sh api once to enable the timezone check)"; fi
docker rm -f "$BOX" >/dev/null 2>&1
[ "$(docker run --rm "$IMG" --version)" = "FinStats $(grep -m1 '^version = ' "$ROOT/Cargo.toml" | cut -d'"' -f2)" ] && ok "commands pass through the entrypoint (--version)" || bad "--version through the entrypoint"
[ "$(docker run --rm --entrypoint sh "$IMG" -c 'test -f /usr/share/zoneinfo/Europe/London && command -v su-exec >/dev/null && echo ok')" = ok ] && ok "timezone data and su-exec are in the image" || bad "timezone data and su-exec"
# Alpine fixes a CVE in its repositories before a new base image ships it (zlib 1.4-r0, CVE-2026-4738, while
# alpine:3.22.8 still carried 1.3.2-r1), so the image must take every update there is when it is built.
stale=$(docker run --rm --entrypoint sh "$IMG" -c 'apk update -q >/dev/null 2>&1 && apk list -u 2>/dev/null')
[ -z "$stale" ] && ok "every Alpine package in the image is the newest its branch has" || bad "Alpine packages with a newer fixed version" "$stale"
exit $fail
