#!/usr/bin/env bash
# How much of finstats the whole suite runs, and every line it never does.
#
# An instrumented build (its own target directory, target/cov) is run through the unit tests and then through every
# stage that starts finstats (api and escalation, browser, socket, badjellyfin, firstrun, cli, geo) with the browser
# recording which bytes of the UI ran, of an unminified build whose source maps lead them back to ui/src. qa-check coverage merges both, writes every line that never ran to
# logs/coverage-<when>.txt and holds the two totals to baseline.json: they may only go up. Minutes, so it runs alone and
# is not part of the everyday gate; run it after adding checks, and before a release.
set -uo pipefail

ROOT="${QA_ROOT:-$(builtin cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"   # through the qa link: no path with /.. after it
ROOT="$(builtin cd "$ROOT" && pwd)"
QA="$ROOT/qa"
QA_TOOLS="${QA_TOOLS:-$QA/tool/target/release}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

for tool in llvm-profdata llvm-cov; do command -v "$tool" >/dev/null || { echo "  ✗ needs $tool (the LLVM tools of the same version as rustc's LLVM)"; exit 1; }; done
ours="$(rustc -vV | sed -n 's/^LLVM version: \([0-9]*\).*/\1/p')"
theirs="$(llvm-cov --version | sed -n 's/.*LLVM version \([0-9]*\).*/\1/p' | head -1)"
[ "$ours" = "$theirs" ] || { echo "  ✗ rustc is built on LLVM $ours and llvm-cov is LLVM $theirs: the profiles would not read"; exit 1; }

# Everything the instrumented code writes goes here, build scripts included (they would litter the checkout).
mkdir -p "$WORK/prof" "$WORK/js" "$QA/logs"
export LLVM_PROFILE_FILE="$WORK/prof/%p-%m.profraw"
export RUSTFLAGS="-C instrument-coverage"
echo "Building finstats with coverage (target/cov)"
npm --prefix "$ROOT/ui" run --silent build >/dev/null 2>&1 || { echo "  ✗ the web UI does not build"; exit 1; }
(builtin cd "$ROOT" && cargo build --release -q --target-dir target/cov) || { echo "  ✗ the instrumented build failed"; exit 1; }
echo "The unit tests"
# Where the test program is, is asked of cargo: its place in the target directory is cargo's own and has moved before, and
# without it every line only a unit test runs was reported as never run (2026-12-14: 87.88 % for what was over 96 %).
tests="$(builtin cd "$ROOT" && cargo test --release --no-run --target-dir target/cov --message-format=json 2>/dev/null | sed -n 's/.*"name":"finstats".*"test":true.*"executable":"\([^"]*\)".*/\1/p' | tail -1)"
[ -x "$tests" ] || { echo "  ✗ cargo does not say where the unit tests' program is: their lines would be missing from the report"; exit 1; }
(builtin cd "$ROOT" && cargo test --release -q --target-dir target/cov 2>&1 | grep -E '^test result|FAILED|panicked') || true
unset RUSTFLAGS

echo "Every stage that starts finstats, against that build"
stages_rc=0
QA_BIN="$ROOT/target/cov/release/finstats" QA_JS_COVERAGE="$WORK/js" bash "$QA/run.sh" api browser socket badjellyfin firstrun cli geo >"$WORK/stages.log" 2>&1 || stages_rc=$?
grep -E '^\S*(PASS|FAIL)' "$WORK/stages.log" | sed 's/^/  /'
[ "$stages_rc" = 0 ] || echo "  (a stage failed under coverage; its output is kept beside the report; what it did run still counts, and the gate itself is qa/run.sh)"
# A finstats stopped with SIGTERM writes its profile as it exits; give the last of them a moment.
sleep 2

llvm-profdata merge -sparse "$WORK"/prof/*.profraw -o "$WORK/all.profdata" || { echo "  ✗ the profiles could not be merged"; exit 1; }
objects=("$ROOT/target/cov/release/finstats" -object "$tests")
llvm-cov export "${objects[@]}" -instr-profile="$WORK/all.profdata" -skip-expansions -ignore-filename-regex='(\.cargo|/rustc/|^/usr/|/qa/)' >"$WORK/export.json" 2>/dev/null \
  || { echo "  ✗ llvm-cov could not read the build"; exit 1; }

report="$QA/logs/coverage-$(date +%Y%m%d-%H%M).txt"
# What the stages said is kept beside the report: a stage that fails only under the instrumented build is read there.
cp "$WORK/stages.log" "${report%.txt}-stages.log"
node "$QA/harness/covered.mjs" "$WORK/js" >"$WORK/ui.json" || { echo "  ✗ what ran of the web UI could not be told by its source"; exit 1; }
if note="$("$QA_TOOLS/qa-check" coverage "$ROOT" "$WORK/export.json" "$WORK/ui.json" "$QA/baseline.json" "$report")"; then
  printf '  \033[32m✓\033[0m %s\n' "$note"
  exit 0
fi
printf '  \033[31m✗\033[0m %s\n' "$note"
exit 1
