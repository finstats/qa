#!/usr/bin/env bash
# The real binary on a throwaway data folder: a new database records the version, an older binary
# than the database refuses (quickly, saying how to fix it, changing nothing), an upgrade moves on.
set -u
BIN="$1/target/release/finstats"; D="$(mktemp -d)"; trap 'rm -rf "$D"' EXIT
# Since 2.5.0 the server listens before it opens the database (so an update has somewhere to show itself): the start
# that must refuse gets a port of its own, on this machine only, or it would ask for 0.0.0.0:8080 and fail on that
# where a finstats is running, or be open to the network for a moment where none is.
export FINSTATS_DATA_DIR="$D" FINSTATS_BIND="127.0.0.1:${QA_DOWNGRADE_PORT:-8636}"
ver() { sqlite3 "$D/finstats.db" "select value from settings where key='app_version'"; }
want="$("$BIN" --version | cut -d' ' -f2)"
"$BIN" relink >/dev/null 2>&1 || { echo "a new database did not start"; exit 1; }
[ "$(ver)" = "$want" ] || { echo "version not recorded: '$(ver)' instead of $want"; exit 1; }
sqlite3 "$D/finstats.db" "update settings set value='999.0.0' where key='app_version'"
out="$(timeout 10 "$BIN" 2>&1)"; code=$?
[ "$code" = 1 ] || { echo "the server started (or hung) on a newer database: exit $code"; exit 1; }
echo "$out" | grep -q "last used by FinStats 999.0.0" && echo "$out" | grep -q "finstats restore" || { echo "unhelpful message: $out"; exit 1; }
[ "$(ver)" = "999.0.0" ] || { echo "a refused start changed the database"; exit 1; }
sqlite3 "$D/finstats.db" "update settings set value='0.1.0' where key='app_version'"
"$BIN" relink >/dev/null 2>&1 && [ "$(ver)" = "$want" ] || { echo "an upgrade did not start or did not move the version on"; exit 1; }
