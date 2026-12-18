#!/usr/bin/env bash
# The first five minutes: an install nobody has set up yet.
#
# This is the one path where an unauthenticated POST changes everything finstats is pointed at, and
# the only stage where the wizard is exercised at all; every other stage starts from a database that
# already knows its Jellyfin. Its own data directory, its own ports, its own pretend Jellyfin.
set -uo pipefail

ROOT="${QA_ROOT:-$(builtin cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"   # through the qa link: no path with /.. after it
QA_TOOLS="${QA_TOOLS:-$ROOT/qa/tool/target/release}"   # the suite's Rust tools: qa-mock, qa-check
BIN="${QA_BIN:-$ROOT/target/release/finstats}"
PORT="${QA_FIRST_APP_PORT:-8391}"
JF="${QA_FIRST_JF_PORT:-8392}"
PASSWORD=qa-correct-horse
fail=0
PIDS=(); WORK=""
cleanup() { for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done; [ -n "$WORK" ] && rm -rf "$WORK"; }
trap cleanup EXIT

ok()  { printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad() { printf '  \033[31m✗\033[0m %s\n      %s\n' "$1" "${2:-}"; fail=1; }
API="http://127.0.0.1:$PORT"
post() { curl -s -o /dev/null -w '%{http_code}' -X POST -H "Origin: $API" -H 'Content-Type: application/json' -d "$2" "$API$1"; }
postj() { curl -s -X POST -H "Origin: $API" -H 'Content-Type: application/json' -d "$2" "$API$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$API$1"; }
status() { curl -sf "$API/api/status"; }
jq_() { "$QA_TOOLS/qa-check" json "$1"; }
configured() { status | jq_ configured; }

[ -x "$BIN" ] || { echo "build first: cargo build --release"; exit 1; }
WORK="$(mktemp -d)"; mkdir -p "$WORK/data"
PORT="$JF" "$QA_TOOLS/qa-mock" jellyfin >"$WORK/mock.log" 2>&1 & PIDS+=($!)
for _ in $(seq 1 100); do curl -sf "http://127.0.0.1:$JF/System/Info/Public" >/dev/null && break; sleep 0.05; done
# No JELLYFIN_URL, no key, an empty directory: exactly what a new install is.
FINSTATS_DATA_DIR="$WORK/data" FINSTATS_BIND="127.0.0.1:$PORT" "$BIN" >"$WORK/finstats.log" 2>&1 & PIDS+=($!)
for _ in $(seq 1 100); do curl -sf "$API/api/status" >/dev/null && break; sleep 0.1; done
curl -sf "$API/api/status" >/dev/null || { echo "finstats did not start:"; tail -20 "$WORK/finstats.log"; exit 1; }

echo "Before the wizard"
[ "$(configured)" = "False" ] && ok "it says it is not set up yet" || bad "it says it is not set up yet" "configured = $(configured)"
# /api/status is answered to anyone: the promise is that it is shape only. Nothing here is a name,
# a title or a count of anything that happened.
s=$(status)
if why=$(printf '%s' "$s" | "$QA_TOOLS/qa-check" status-shape); then ok "the unauthenticated status is shape only, and says nothing it has not got"; else bad "the unauthenticated status is shape only" "$why"; fi

blocked=""
for p in /api/auth/me /api/summary /api/activity /api/users /api/settings /api/tasks /api/backups /api/server /api/recap /api/search?q=a; do
  c=$(code "$p"); [ "$c" = 401 ] || blocked+="$p → $c  "
done
[ -z "$blocked" ] && ok "nothing else answers without a session (10 endpoints)" || bad "nothing else answers without a session" "$blocked"
[ "$(code /)" = 200 ] && ok "the wizard itself is served" || bad "the wizard itself is served" "$(code /)"
# Signing in is meaningless before there is a Jellyfin to ask, and says so rather than failing oddly.
c=$(post /api/auth/login "{\"username\":\"alex\",\"password\":\"$PASSWORD\"}")
[ "$c" = 409 ] && ok "signing in before there is a Jellyfin is a plain 409" || bad "signing in before there is a Jellyfin" "$c"

echo "The wizard"
# Until it is set up, whoever reaches the port first could point FinStats at a Jellyfin of their own and be its
# administrator, or use the test to look around the network. A code in the log, which only the owner reads, comes first.
CODE=$(grep -o 'Setup code: [A-Z0-9-]*' "$WORK/finstats.log" | head -1 | cut -d' ' -f3)
[[ "$CODE" =~ ^[A-Z0-9]{4}-[A-Z0-9]{4}$ ]] && ok "the log names a one-time setup code" || bad "the log names a one-time setup code" "$(grep -i setup "$WORK/finstats.log" | head -3)"
c=$(post /api/setup/test "{\"url\":\"http://127.0.0.1:$JF\"}");                 [ "$c" = 428 ] && ok "without the code the wizard tests nothing" || bad "without the code the wizard tests nothing" "$c"
c=$(post /api/setup/test "{\"url\":\"http://127.0.0.1:$JF\",\"code\":\"AAAA-AAAA\"}"); [ "$c" = 428 ] && ok "…nor with a wrong one" || bad "…nor with a wrong one" "$c"
c=$(post /api/setup "{\"url\":\"http://127.0.0.1:$JF\",\"username\":\"alex\",\"password\":\"$PASSWORD\",\"code\":\"AAAA-AAAA\"}")
[ "$c" = 428 ] && [ "$(configured)" = "False" ] && ok "…and the right administrator with a wrong code sets nothing up" || bad "a wrong code set it up" "$c"
lower=$(printf '%s' "$CODE" | tr 'A-Z' 'a-z' | tr -d '-')
c=$(post /api/setup/test '{"url":"not a url","code":"'"$lower"'"}');            [ "$c" = 400 ] && ok "an address that is not one is refused (the code typed in lower case, without its dash)" || bad "an address that is not one" "$c"
c=$(post /api/setup/test '{"url":"http://127.0.0.1:1","code":"'"$CODE"'"}');   [ "$c" = 502 ] && ok "an address with nothing behind it says so" || bad "an address with nothing behind it" "$c"
name=$(postj /api/setup/test "{\"url\":\"http://127.0.0.1:$JF\",\"code\":\"$CODE\"}" | jq_ server_name)
[ "$name" = "Home Cinema" ] && ok "a real one comes back named, before anything is saved" || bad "a real one comes back named" "$name"
[ "$(configured)" = "False" ] && ok "…and testing an address sets nothing up" || bad "testing an address set it up"

c=$(post /api/setup "{\"url\":\"http://127.0.0.1:$JF\",\"username\":\"alex\",\"password\":\"wrong\",\"code\":\"$CODE\"}")
[ "$c" = 401 ] && ok "a wrong password gets nowhere" || bad "a wrong password" "$c"
# The account that sets finstats up has to be a Jellyfin administrator: finstats needs an API key,
# and a key is the whole library. sam is not one.
c=$(post /api/setup "{\"url\":\"http://127.0.0.1:$JF\",\"username\":\"sam\",\"password\":\"$PASSWORD\",\"code\":\"$CODE\"}")
[ "$c" = 403 ] && ok "an ordinary Jellyfin account may not set finstats up" || bad "an ordinary account was allowed to" "$c"
[ "$(configured)" = "False" ] && ok "…and neither refusal left anything behind" || bad "a refused wizard still configured it"
[ -z "$(sqlite3 "$WORK/data/finstats.db" "SELECT value FROM settings WHERE key = 'jellyfin_api_key'")" ] \
  && ok "…and no key was written" || bad "a key was written by a refused wizard"

hdr="$WORK/setup-headers"
body=$(curl -s -D "$hdr" -X POST -H "Origin: $API" -H 'Content-Type: application/json' \
  -d "{\"url\":\"http://127.0.0.1:$JF\",\"username\":\"alex\",\"password\":\"$PASSWORD\",\"code\":\"$CODE\"}" "$API/api/setup")
if echo "$body" | grep -q '"is_admin":true'; then ok "the administrator finishes the wizard and is signed in"; else bad "the administrator finishes the wizard" "$body"; fi
grep -qi 'set-cookie: finstats_session=[hp][0-9a-f]\{64\}.*HttpOnly' "$hdr" && ok "…with a session cookie of finstats' own" || bad "…with a session cookie" "$(grep -ai set-cookie "$hdr")"
[ "$(configured)" = "True" ] && ok "…and it is set up" || bad "it is not set up afterwards"
[ "$(status | jq_ server_name)" = "Home Cinema" ] && ok "…and knows the server's name" || bad "it does not know the server's name"

key=$(sqlite3 "$WORK/data/finstats.db" "SELECT value FROM settings WHERE key = 'jellyfin_api_key'")
case "$key" in qa-made-key-*) ok "finstats made itself an API key rather than being handed one" ;; *) bad "the stored key is not one finstats made" "$key" ;; esac
[ "$(sqlite3 "$WORK/data/finstats.db" "SELECT COUNT(*) FROM users WHERE is_admin = 1")" -ge 1 ] \
  && ok "…and went straight on to read the server" || bad "nothing was synced after the wizard"
# Jellyfin named everybody by its own ids; a new install keeps each with its server in front (2.5.0), the administrator
# who set it up and the session the wizard gave them included. One person under two ids would be two people.
people=$(sqlite3 "$WORK/data/finstats.db" "SELECT COUNT(*) || ' ' || COALESCE(SUM(id GLOB '1:[0-9a-f]*' AND LENGTH(id) = 34), 0) || ' ' || COUNT(DISTINCT SUBSTR(id, INSTR(id, ':') + 1)) FROM users")
case "$people" in "0 "*) bad "…and keeps everybody under an id with its server" "nobody was read" ;; *) set -- $people; [ "$1" = "$2" ] && [ "$1" = "$3" ] && ok "…and keeps everybody under an id with its server ($1 people, each once)" || bad "…and keeps everybody under an id with its server" "$1 people, $2 with a server, $3 different" ;; esac
who=$(sqlite3 "$WORK/data/finstats.db" "SELECT s.user_id || ' ' || (SELECT COUNT(*) FROM users u WHERE u.id = s.user_id AND u.name = 'alex' AND u.is_admin = 1) FROM sessions s")
case "$who" in 1:????????????????????????????????" 1") ok "…and the session the wizard gave is that administrator's, by that id" ;; *) bad "…and the session the wizard gave is that administrator's, by that id" "$who" ;; esac
[ "$(printf '%s' "$body" | jq_ user.id)" = "${who%% *}" ] && ok "…who is answered by it" || bad "…who is answered by it" "$body"
left=$(curl -sf "http://127.0.0.1:$JF/qa/logins" | "$QA_TOOLS/qa-check" logins-left)
[ "$left" = 0 ] && ok "…and left no Jellyfin session of its own open" || bad "$left Jellyfin session(s) were left open"

echo "After the wizard"
for u in "/api/setup" "/api/setup/test"; do
  c=$(post "$u" "{\"url\":\"http://evil.example\",\"username\":\"alex\",\"password\":\"$PASSWORD\",\"code\":\"$CODE\"}")
  [ "$c" = 409 ] && ok "$u is closed for good" || bad "$u is closed for good" "$c"
done
now=$(sqlite3 "$WORK/data/finstats.db" "SELECT value FROM settings WHERE key = 'jellyfin_url'")
[ "$now" = "http://127.0.0.1:$JF" ] && ok "…and finstats still points where it was set up" || bad "the address moved" "$now"
c=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Origin: https://evil.example' -H 'Content-Type: application/json' \
  -d '{"url":"http://evil.example"}' "$API/api/setup")
[ "$c" = 403 ] && ok "…and a cross-site attempt is refused before it is even read" || bad "a cross-site setup attempt" "$c"

grep -q "$CODE" "$WORK/finstats.log" && [ "$(grep -c "$CODE" "$WORK/finstats.log")" = 1 ] && ok "the code is in the log once, and nowhere after" || bad "the code is in the log once" "$(grep -c "$CODE" "$WORK/finstats.log")"
grep -qE 'ERROR|panicked' "$WORK/finstats.log" && bad "no errors in the log" "$(grep -E 'ERROR|panicked' "$WORK/finstats.log" | head -5)" || ok "no errors or panics in the log"

# The same wizard in a browser, on a second install nobody has set up: the page in front of those endpoints.
echo "The wizard, in a browser"
WPORT="${QA_FIRST_WIZ_APP_PORT:-8393}"; WJF="${QA_FIRST_WIZ_JF_PORT:-8394}"
mkdir -p "$WORK/wizard/data"
PORT="$WJF" "$QA_TOOLS/qa-mock" jellyfin >"$WORK/wizard/mock.log" 2>&1 & PIDS+=($!)
for _ in $(seq 1 100); do curl -sf "http://127.0.0.1:$WJF/System/Info/Public" >/dev/null && break; sleep 0.05; done
FINSTATS_DATA_DIR="$WORK/wizard/data" FINSTATS_BIND="127.0.0.1:$WPORT" "$BIN" >"$WORK/wizard/finstats.log" 2>&1 & PIDS+=($!)
for _ in $(seq 1 100); do curl -sf "http://127.0.0.1:$WPORT/api/status" >/dev/null && break; sleep 0.1; done
CODE=$(grep -o 'Setup code: [A-Z0-9-]*' "$WORK/wizard/finstats.log" | head -1 | cut -d' ' -f3)
BASE="http://127.0.0.1:$WPORT" JF_PORT="$WJF" PASSWORD="$PASSWORD" SETUP_CODE="$CODE" node "$(dirname "${BASH_SOURCE[0]}")/wizard.mjs" || fail=1
grep -qE 'ERROR|panicked' "$WORK/wizard/finstats.log" && bad "no errors in its log" "$(grep -E 'ERROR|panicked' "$WORK/wizard/finstats.log" | head -5)" || ok "no errors or panics in its log"
exit $fail
