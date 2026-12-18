#!/usr/bin/env bash
# What FinStats and the trackers write is never committed by accident: each name below is ignored by .gitignore and
# .dockerignore, and refused by the pre-commit hook even when it is added past .gitignore (fifth pass #18).
set -uo pipefail
ROOT="$1"
NAMES=(finstats-backup-20261029-031500.jsonl.gz finstats-backup-20261029-031500.jsonl.gz.part backups/finstats-backup-20261029-031500.jsonl.gz
       Tautulli.zip tautulli_backup.zip restore-upload.tmp jellystat-upload.tmp streamystats-upload.tmp tautulli-upload.db
       jellystat-upload.tmp.rows finstats.db.bak finstats.db.part finstats-2.3.1-20261029-031500.db export.jsonl streamystats-backup-x.json)
fail=0
for n in "${NAMES[@]}"; do
  git -C "$ROOT" check-ignore --no-index -q "$n" || { echo ".gitignore lets in $n"; fail=1; }
done
# .dockerignore, read as Docker reads it: a pattern per line, matched against the path from the context's root.
mapfile -t DOCKER < <(grep -vE '^\s*(#|$)' "$ROOT/.dockerignore")
for n in "${NAMES[@]}"; do
  hit=0
  for p in "${DOCKER[@]}"; do
    # shellcheck disable=SC2053
    [[ "$n" == $p || "$n" == $p/* || "${n##*/}" == $p ]] && { hit=1; break; }
  done
  [ "$hit" = 1 ] || { echo ".dockerignore lets in $n"; fail=1; }
done
# The hook, in a throwaway repository with every name forced in.
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
git -C "$TMP" init -q && mkdir -p "$TMP/backups"
for n in "${NAMES[@]}"; do echo x > "$TMP/$n"; git -C "$TMP" add -f "$n"; done
out=$(builtin cd "$TMP" && sh "$ROOT/.githooks/pre-commit" 2>&1)
for n in "${NAMES[@]}"; do
  grep -qF "'$n'" <<< "$out" || { echo "the pre-commit hook lets in $n"; fail=1; }
done
exit $fail
