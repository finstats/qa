#!/usr/bin/env bash
# The command line: everything finstats does without serving (its version, its help, a backup and a restore,
# an import from Streamystats, a re-link) and what it does with a command it does not know.
#
# No server and no ports: each case runs the binary against a data folder of its own and looks at what it left.
set -uo pipefail

ROOT="${QA_ROOT:-$(builtin cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"   # through the qa link: no path with /.. after it
BIN="${QA_BIN:-$ROOT/target/release/finstats}"
fail=0
WORK=""
trap '[ -n "$WORK" ] && rm -rf "$WORK"' EXIT
ok()  { printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad() { printf '  \033[31m✗\033[0m %s\n      %s\n' "$1" "${2:-}"; fail=1; }

[ -x "$BIN" ] || { echo "build first: cargo build --release"; exit 1; }
WORK="$(mktemp -d)"
VERSION="$(sed -n 's/^version = "\(.*\)"/\1/p' "$ROOT/Cargo.toml" | head -1)"
# Every case runs from an empty folder with the data folder pointed somewhere that does not exist yet, so
# whatever a command leaves behind is there to be seen.
run() { local name="$1"; shift; mkdir -p "$WORK/$name/cwd"; (builtin cd "$WORK/$name/cwd" && FINSTATS_DATA_DIR="$WORK/$name/data" "$BIN" "$@" >"$WORK/$name/out" 2>&1); echo $? >"$WORK/$name/rc"; }
rc() { cat "$WORK/$1/rc"; }
out() { cat "$WORK/$1/out"; }
untouched() { [ ! -e "$WORK/$1/data" ] && [ -z "$(ls -A "$WORK/$1/cwd")" ]; }

echo "Asking about finstats"
for flag in --version -V; do
  run "version$flag" "$flag"
  if [ "$(rc "version$flag")" = 0 ] && [ "$(out "version$flag")" = "FinStats $VERSION" ]; then ok "$flag prints the version and nothing else"; else bad "$flag prints the version and nothing else" "rc $(rc "version$flag"): $(out "version$flag")"; fi
  untouched "version$flag" && ok "$flag creates no data folder" || bad "$flag creates no data folder"
done
for flag in --help -h help; do
  run "help$flag" "$flag"
  [ "$(rc "help$flag")" = 0 ] && grep -q "^USAGE:" "$WORK/help$flag/out" && ok "$flag prints the usage" || bad "$flag prints the usage" "$(out "help$flag" | head -3)"
  untouched "help$flag" && ok "$flag creates no data folder" || bad "$flag creates no data folder"
done
# The help is where somebody running finstats by hand learns what it reads: every command it takes, and every
# variable of its own the code reads.
missing=""
for cmd in import-jellystat import-streamystats backup restore relink --version; do grep -q -- "finstats $cmd" "$WORK/help--help/out" || missing="$missing $cmd"; done
for var in $(grep -rhoE 'env::var(_os)?\("(FINSTATS|JELLYFIN)_[A-Z_]+"' "$ROOT/src" | grep -oE '(FINSTATS|JELLYFIN)_[A-Z_]+' | sort -u); do
  grep -q "$var" "$WORK/help--help/out" || missing="$missing $var"
done
[ -z "$missing" ] && ok "the help names every command and every variable finstats reads" || bad "the help names every command and every variable finstats reads" "missing:$missing"

echo "A command it does not know"
run typo bakcup
[ "$(rc typo)" != 0 ] && grep -q 'unknown command `bakcup`' "$WORK/typo/out" && grep -q "^USAGE:" "$WORK/typo/out" \
  && ok "a mistyped command fails, names what was typed and shows the usage" || bad "a mistyped command fails, names what was typed and shows the usage" "rc $(rc typo): $(out typo | head -3)"
untouched typo && ok "a mistyped command creates and opens no database" || bad "a mistyped command creates and opens no database" "$(ls -R "$WORK/typo" | head -8)"
for cmd in import-jellystat import-streamystats restore; do
  run "nofile-$cmd" "$cmd"
  [ "$(rc "nofile-$cmd")" != 0 ] && grep -q "usage: finstats $cmd <file>" "$WORK/nofile-$cmd/out" && ok "$cmd without a file says how it is used" || bad "$cmd without a file says how it is used" "$(out "nofile-$cmd" | head -3)"
  untouched "nofile-$cmd" && ok "$cmd without a file creates and opens no database" || bad "$cmd without a file creates and opens no database"
done
run nosuch import-streamystats "$WORK/no-such-backup.json"
[ "$(rc nosuch)" != 0 ] && grep -qi "no-such-backup.json\|No such file" "$WORK/nosuch/out" && ok "a file that is not there is named as not there" || bad "a file that is not there is named as not there" "$(out nosuch | head -3)"

echo "Importing, backing up, restoring, re-linking"
cat >"$WORK/streamystats.json" <<'JSON'
{"exportInfo":{"timestamp":"2025-06-05T00:00:00.000Z","serverName":"QA","version":"streamystats","exportType":"backup"},
 "counts":{"sessions":2},"server":{"id":1,"name":"QA"},
 "sessions":[
  {"id":"qa-cli-1","userId":"bfff6d206cbcd6ac0870a4f48c7c313b","userName":"sam","itemId":"0123456789abcdef0123456789abcdef","itemName":"Big Buck Bunny",
   "playDuration":900,"startTime":"2025-06-02T20:00:00.000Z","endTime":"2025-06-02T20:20:00.000Z","isInferred":false,"isActive":true,"playMethod":"DirectPlay"},
  {"id":"inferred:mark-watched:1:qa","userId":"bfff6d206cbcd6ac0870a4f48c7c313b","userName":"sam","itemId":"0123456789abcdef0123456789abcdef","itemName":"Big Buck Bunny",
   "playDuration":7200,"startTime":"2025-06-04T09:00:00.000Z","endTime":"2025-06-04T09:00:00.000Z","isInferred":true,"isActive":false}
 ],"hiddenRecommendations":[]}
JSON
mkdir -p "$WORK/life/cwd"
life() { (builtin cd "$WORK/life/cwd" && FINSTATS_DATA_DIR="$WORK/life/data" "$BIN" "$@" 2>&1); }
said="$(life import-streamystats "$WORK/streamystats.json")"; code=$?
[ $code = 0 ] && grep -q "^Imported 1 plays (0 already present, 1 marked watched but never played) and 1 users from 2 sessions" <<<"$said" \
  && ok "import-streamystats imports a play, counts the one marked watched, and says so" || bad "import-streamystats imports a play, counts the one marked watched, and says so" "$said"
said="$(life import-streamystats "$WORK/streamystats.json")"
grep -q "^Imported 0 plays (1 already present" <<<"$said" && ok "the same file twice adds nothing" || bad "the same file twice adds nothing" "$said"
plays="$(sqlite3 -readonly "$WORK/life/data/finstats.db" 'select count(*) from playbacks')"
[ "$plays" = 1 ] && ok "one play is in the database" || bad "one play is in the database" "$plays"
# The file names sam and the film as Jellyfin does, as every tracker's file does. What is kept has its server in front
# (2.5.0), for the play and for the person the import made; and the second import above found it under that id.
KEPT_PLAY="1:bfff6d206cbcd6ac0870a4f48c7c313b 1:0123456789abcdef0123456789abcdef"
ids_of() { sqlite3 -readonly "$1/finstats.db" "select group_concat(user_id || ' ' || item_id, ' | ') from playbacks"; }
[ "$(ids_of "$WORK/life/data")" = "$KEPT_PLAY" ] && ok "the play is kept under the ids finstats keeps, each with its server" || bad "the play is kept under the ids finstats keeps, each with its server" "$(ids_of "$WORK/life/data")"
[ "$(sqlite3 -readonly "$WORK/life/data/finstats.db" "select group_concat(id) from users")" = "1:bfff6d206cbcd6ac0870a4f48c7c313b" ] && ok "and so is the person the file named" \
  || bad "and so is the person the file named" "$(sqlite3 -readonly "$WORK/life/data/finstats.db" "select group_concat(id) from users")"
said="$(life backup)"; code=$?
file="$(ls "$WORK/life/data/backups/"finstats-backup-*.jsonl.gz 2>/dev/null | head -1)"
[ $code = 0 ] && [ -n "$file" ] && grep -q "^Wrote .*finstats-backup-.*\.jsonl\.gz (1 plays" <<<"$said" && ok "backup writes a file into the data folder and says what is in it" || bad "backup writes a file into the data folder and says what is in it" "$said"
ls "$WORK/life/data/backups/" | grep -q '\.part$' && bad "backup leaves no partial file" || ok "backup leaves no partial file"
mkdir -p "$WORK/other/cwd"
said="$( (builtin cd "$WORK/other/cwd" && FINSTATS_DATA_DIR="$WORK/other/data" "$BIN" restore "$file" 2>&1) )"; code=$?
[ $code = 0 ] && grep -q "^Restored 1 plays (0 already present)" <<<"$said" && ok "restore merges the backup into another install" || bad "restore merges the backup into another install" "$said"
[ "$(sqlite3 -readonly "$WORK/other/data/finstats.db" 'select item_name from playbacks')" = "Big Buck Bunny" ] && ok "the restored play is the same play" || bad "the restored play is the same play"
[ "$(ids_of "$WORK/other/data")" = "$KEPT_PLAY" ] && ok "by the same person, of the same title, under the ids finstats keeps" || bad "by the same person, of the same title, under the ids finstats keeps" "$(ids_of "$WORK/other/data")"
said="$( (builtin cd "$WORK/other/cwd" && FINSTATS_DATA_DIR="$WORK/other/data" "$BIN" restore "$file" 2>&1) )"
grep -q "^Restored 0 plays (1 already present)" <<<"$said" && ok "restoring twice adds nothing" || bad "restoring twice adds nothing" "$said"
# The backup says its ids carry their server, and they do. The same history as a backup from before 2.5.0 wrote it (the
# first kind of file, every id as Jellyfin has it) is the same history: restored over this one it adds nothing, and into
# an empty install it is kept as finstats keeps ids now. That is what stands between an old backup and every play twice.
head1="$(zcat "$file" | head -1)"
grep -q '"finstats_backup":2' <<<"$head1" && zcat "$file" | grep -q '"user_id":"1:bfff6d206cbcd6ac0870a4f48c7c313b"' && ! zcat "$file" | grep -q '"user_id":"bfff6d206cbcd6ac0870a4f48c7c313b"' \
  && ok "the backup is of the second kind: it says so, and names the person with their server" || bad "the backup is of the second kind: it says so, and names the person with their server" "$head1"
old="$WORK/finstats-backup-before-servers.jsonl.gz"
zcat "$file" | sed -e '1s/"finstats_backup":2/"finstats_backup":1/' -e 's/"1:\([0-9a-f]\{32\}\)"/"\1"/g' -e 's/restored:1:\([0-9a-f]\{32\}\):/restored:\1:/g' | gzip >"$old"
if zcat "$old" | grep -q '"1:[0-9a-f]\{32\}"' || ! zcat "$old" | grep -q '"user_id":"bfff6d206cbcd6ac0870a4f48c7c313b"'; then bad "(the old backup could not be written as one from before 2.5.0)" "$(zcat "$old" | head -3 | cut -c1-300)"; fi
said="$( (builtin cd "$WORK/other/cwd" && FINSTATS_DATA_DIR="$WORK/other/data" "$BIN" restore "$old" 2>&1) )"
grep -q "^Restored 0 plays (1 already present)" <<<"$said" && [ "$(ids_of "$WORK/other/data")" = "$KEPT_PLAY" ] && ok "a backup from before ids carried a server is the same history: restored over it, it adds nothing" \
  || bad "a backup from before ids carried a server is the same history: restored over it, it adds nothing" "$said; plays: $(ids_of "$WORK/other/data")"
mkdir -p "$WORK/old/cwd"
said="$( (builtin cd "$WORK/old/cwd" && FINSTATS_DATA_DIR="$WORK/old/data" "$BIN" restore "$old" 2>&1) )"
grep -q "^Restored 1 plays (0 already present)" <<<"$said" && [ "$(ids_of "$WORK/old/data")" = "$KEPT_PLAY" ] && ok "and into an empty install its play is kept with its server" \
  || bad "and into an empty install its play is kept with its server" "$said; plays: $(ids_of "$WORK/old/data")"
said="$( (builtin cd "$WORK/old/cwd" && FINSTATS_DATA_DIR="$WORK/old/data" "$BIN" restore "$file" 2>&1) )"
grep -q "^Restored 0 plays (1 already present)" <<<"$said" && ok "where today's backup of the same history then adds nothing either" || bad "where today's backup of the same history then adds nothing either" "$said"
# What a file may not do is say it is of today's kind and name somebody without a server, or with one finstats does not
# follow: its ids would be kept as written, history under an id nobody has. It is refused whole, and nothing of it is kept.
for odd in none other; do
  f="$WORK/finstats-backup-odd-$odd.jsonl.gz"
  case "$odd" in none) zcat "$file" | sed -e 's/"1:\([0-9a-f]\{32\}\)"/"\1"/g' | gzip >"$f" ;; other) zcat "$file" | sed -e 's/"1:\([0-9a-f]\{32\}\)"/"2:\1"/g' | gzip >"$f" ;; esac
  mkdir -p "$WORK/odd-$odd/cwd"
  said="$( (builtin cd "$WORK/odd-$odd/cwd" && FINSTATS_DATA_DIR="$WORK/odd-$odd/data" "$BIN" restore "$f" 2>&1) )"; code=$?
  kept=$(sqlite3 -readonly "$WORK/odd-$odd/data/finstats.db" 'select (select count(*) from playbacks) + (select count(*) from users)' 2>/dev/null || echo 0)
  what="a backup of today's kind whose ids have $( [ "$odd" = none ] && echo "no server" || echo "another server's number" ) is refused, and nothing of it is kept"
  [ $code != 0 ] && [ "$kept" = 0 ] && ! grep -qi "panicked" <<<"$said" && ok "$what" || bad "$what" "rc $code, $kept rows kept: $(tail -2 <<<"$said")"
done
said="$(life relink)"; code=$?
[ $code = 0 ] && grep -q "^Re-linked 0 title plays and 0 episode plays" <<<"$said" && ok "relink runs and reports what it did" || bad "relink runs and reports what it did" "$said"
grep -qi "error\|panicked" <<<"$(life relink)" && bad "relink is quiet when there is nothing to do" || ok "relink is quiet when there is nothing to do"

echo "Starting with half a connection"
mkdir -p "$WORK/half/cwd"
started=$(date +%s%N)
said="$( (builtin cd "$WORK/half/cwd" && FINSTATS_DATA_DIR="$WORK/half/data" FINSTATS_BIND=127.0.0.1:0 JELLYFIN_URL=http://127.0.0.1:9 timeout 20 "$BIN" 2>&1) )"; code=$?
took=$(( ($(date +%s%N) - started) / 1000000 ))
[ $code != 0 ] && [ $code != 124 ] && grep -q "JELLYFIN_URL and JELLYFIN_API_KEY must be set together" <<<"$said" && ok "JELLYFIN_URL without its key refuses to start, and says why" || bad "JELLYFIN_URL without its key refuses to start, and says why" "rc $code: $(tail -3 <<<"$said")"
[ "$took" -lt 5000 ] && ok "and at once (${took} ms)" || bad "and at once" "${took} ms"

exit $fail
