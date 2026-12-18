#!/usr/bin/env bash
# Links each project's qa/ to its suite in this repository: ../finstats/qa -> ../qa/finstats, and the same for FinUI and
# FinMotion. The projects are looked for beside this repository; one that is missing is skipped. Run it once after a clone.
set -eu
HERE="$(cd "$(dirname "$0")" && pwd -P)"; NAME="$(basename "$HERE")"; fail=0
for p in finstats finui finmotion; do
  dir="$(dirname "$HERE")/$p"
  if [ ! -d "$dir" ]; then echo "$p: no checkout at $dir, skipped"; continue; fi
  if [ -L "$dir/qa" ]; then echo "$p: qa -> $(readlink "$dir/qa") already"; continue; fi
  if [ -e "$dir/qa" ]; then echo "$p: $dir/qa is a folder, not a link: move it away first" >&2; fail=1; continue; fi
  ln -s "../$NAME/$p" "$dir/qa" && echo "$p: qa -> ../$NAME/$p"
done
exit $fail
