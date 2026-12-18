#!/usr/bin/env bash
# FinUI's QA: its rule checker (check.mjs), its tests (test/) and a walk of the built site in a browser (walk.mjs), all here.
# Exit 0 when all hold.
#   qa/run.sh            everything
#   qa/run.sh test       the tests only
#   qa/run.sh walk       the walk only
set -u
QA="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(dirname "$QA")"
# Run as finui/qa/run.sh the folder above is finui; run from the QA repository itself, finui is beside it.
[ -e "$ROOT/registry.json" ] || ROOT="$(dirname "$ROOT")/finui"; ROOT="${FINUI_DIR:-$ROOT}"
only="${1:-}"; fail=0
[ -d "$ROOT/node_modules" ] || npm --prefix "$ROOT" ci --ignore-scripts || exit 1
[ -d "$QA/node_modules" ] || npm --prefix "$QA" ci --ignore-scripts || exit 1

if [ -z "$only" ]; then
  printf '\n== FinUI check\n'; FINUI_DIR="$ROOT" node "$QA/check.mjs" || fail=1
fi
if [ "$only" != walk ]; then
  printf '\n== FinUI tests\n'
  node --test "$QA"/test/*.test.mjs 2>&1 | grep -E '^(✖|ℹ (tests|pass|fail))|not ok|^  [A-Za-z]*Error'; [ "${PIPESTATUS[0]}" = 0 ] || fail=1
fi
if [ "$only" != test ]; then
  printf '\n== FinUI site in a browser\n'; node "$QA/walk.mjs" || fail=1
fi
[ $fail = 0 ] && printf '\nPASS\n' || printf '\nFAIL\n'
exit $fail
