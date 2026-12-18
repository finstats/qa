#!/usr/bin/env bash
# FinMotion's QA: its rule checker (check.mjs) and its tests (test/), both here. Exit 0 when all hold.
#   qa/run.sh            everything
#   qa/run.sh test       the tests only
set -u
QA="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(dirname "$QA")"
# Run as finmotion/qa/run.sh the folder above is finmotion; run from the QA repository itself, finmotion is beside it.
[ -e "$ROOT/components/motion" ] || ROOT="$(dirname "$ROOT")/finmotion"; ROOT="${FINMOTION_DIR:-$ROOT}"
fail=0
if [ "${1:-}" != test ]; then
  printf '\n== FinMotion check\n'; FINMOTION_DIR="$ROOT" node "$QA/check.mjs" || fail=1
fi
printf '\n== FinMotion tests\n'
FINMOTION_DIR="$ROOT" node --experimental-vm-modules --no-warnings --test --test-force-exit "$QA"/test/*.test.mjs 2>&1 | grep -E '^(✔|✖|ℹ (tests|pass|fail))|not ok|Error' ; [ "${PIPESTATUS[0]}" = 0 ] || fail=1
[ $fail = 0 ] && printf '\nPASS\n' || printf '\nFAIL\n'
exit $fail
