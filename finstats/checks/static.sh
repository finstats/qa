#!/usr/bin/env bash
# Static checks: nothing is started. Usage: static.sh <repo root>
set -uo pipefail
ROOT="$1"; builtin cd "$ROOT" || exit 1
QA="$ROOT/qa"
# The rules themselves are Rust (qa/tool/check); run.sh builds them, and so does this when run on its own.
T="${QA_TOOLS:-$QA/tool/target/release}"
[ -n "${QA_TOOLS:-}" ] || cargo build --release -q -p qa-check --manifest-path "$QA/tool/Cargo.toml" || exit 1
fail=0
ok()   { printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad()  { printf '  \033[31m✗\033[0m %s\n' "$1"; [ -n "${2:-}" ] && printf '%s\n' "$2" | sed 's/^/      /' | head -25; fail=1; }
check() { local name="$1"; shift; local out; if out=$("$@" 2>&1); then ok "$name"; else bad "$name" "$out"; fi; }

# cargo works offline when the registry is cached; fall back to the network when it is not.
CARGO_NET="--offline"; cargo metadata --offline --format-version 1 >/dev/null 2>&1 || CARGO_NET=""

echo "Rust"
check "release build" cargo build --release $CARGO_NET
check "an older version refuses a newer database, an upgrade still starts" bash "$QA/checks/downgrade.sh" "$ROOT"
check "every start of the binary here has a data folder of its own, never the live ./data" "$T/qa-check" own-data-dir "$QA"
out=$(cargo test --release $CARGO_NET 2>&1); if echo "$out" | grep -q "test result: ok"; then ok "unit tests ($(echo "$out" | grep -o '[0-9]* passed' | head -1))"; else bad "unit tests" "$(echo "$out" | grep -E 'FAILED|panicked|failed' -A4)"; fi
out=$(cargo test --release -q --manifest-path "$QA/tool/Cargo.toml" 2>&1); if echo "$out" | grep -q "test result: ok" && ! echo "$out" | grep -q "FAILED"; then ok "the QA tools' own unit tests"; else bad "the QA tools' own unit tests" "$(echo "$out" | grep -E 'FAILED|panicked|error' -A4)"; fi
# The code base is not clippy-clean and is not meant to be reformatted; the rule is "add no new warnings".
BASE_FILE="$QA/baseline.json"
warnings=$(cargo clippy --all-targets $CARGO_NET 2>&1 | grep -c '^warning' || true)
allowed=$("$T/qa-check" json clippy_warnings <"$BASE_FILE" 2>/dev/null); [[ "$allowed" =~ ^[0-9]+$ ]] || allowed=0
if [ "$warnings" -le "$allowed" ]; then ok "clippy: $warnings warnings (budget $allowed)"; else bad "clippy: $warnings warnings, budget is $allowed" "$(cargo clippy --all-targets $CARGO_NET 2>&1 | grep -A6 '^warning' | head -40)"; fi
check "no rustfmt run by accident (long lines are deliberate)" bash -c '[ "$(awk "length > 140" src/*.rs | wc -l)" -gt 100 ]'

echo "Web UI"
# The compiler is the judge of names, imports and every prop, in the UI and in the checks' own entry beside it.
check "the types hold: every name imported and used is there, every prop is one its component takes" npm --prefix ui run --silent check
check "…and so do those of the checks' own entry (qa/harness)" ui/node_modules/.bin/tsc --noEmit -p qa/harness/tsconfig.json
check "every entry guards its addresses first, and nothing a build makes is committed" node "$QA/checks/ui.mjs" "$ROOT"
# The CSP is style-src 'self': an inline style attribute or <style> block would simply not apply.
check "FinStats' own backups, upload leftovers and the trackers' files are ignored and refused by the hook" bash "$QA/checks/ignored.sh" "$ROOT"
check "no inline styles in markup (CSP)" bash -c '! grep -nE "<style|style=\"" web/index.html'
# The mockups were where FinUI and FinMotion began; they live in those repositories now, and finstats ships none.
check "no mockup pages in the UI: no file under web/ is one, and no route opens one" bash -c '[ -z "$(find web -iname "*mockup*")" ] && ! grep -rniE "mockup" ui/src web/index.html src/api.rs'
check "no external hosts in the UI (fonts, scripts, images)" "$T/qa-check" hosts "$ROOT"
check "a class the scripts still use has not lost its style since the release before" node "$QA/checks/styled.mjs" "$ROOT"
check "no two sections of Settings share an icon" bash -c 'i=$(grep -hoE "^  icon: .[a-zA-Z]+." ui/src/settings/*.tsx | sort); [ "$(wc -l <<< "$i")" -ge 15 ] || { echo "only these sections were read: $i"; exit 1; }; d=$(uniq -d <<< "$i"); [ -z "$d" ] || { echo "$d"; false; }'
check "CSS braces balance" "$T/qa-check" css-braces "$ROOT"

echo "Release hygiene"
check "Cargo.toml, Cargo.lock and the newest changelog entry agree" "$T/qa-check" versions "$ROOT"
check "every changelog version has an annotated tag, and the newest tag is the newest entry" "$T/qa-check" tags "$ROOT"
check "THIRD-PARTY.json is what tools/make-third-party.py writes today" "$T/qa-check" third-party "$ROOT"
check "README.md's Languages section and .github/languages.svg are what tools/make-languages.py draws today" python3 tools/make-languages.py --check
check "every route in api.rs is described in the docs repository's HTTP API page" "$T/qa-check" routes "$ROOT"
check "every route, and every permission, is exercised by this suite" "$T/qa-check" covered "$ROOT"

check "the release workflow is valid YAML with its jobs in order, and QA allowed to fail" "$T/qa-check" workflow "$ROOT"
check "docs point at the image this repository publishes, not at a local tag" "$T/qa-check" docs-image "$ROOT"
check "a clean checkout contains everything the Dockerfile copies" bash -c 'for p in Cargo.toml Cargo.lock CHANGELOG.md docker-entrypoint.sh src/main.rs web/index.html web/assets/app.css build.rs ui/package.json ui/package-lock.json ui/build.mjs ui/src/main.ts; do git ls-files --error-unmatch "$p" >/dev/null || exit 1; done'

echo "Repository (this goes public)"
check "nothing private is tracked (databases, backups, exports, env files, this suite, the UX checklist)" bash -c '! git ls-files | grep -nE "(^|/)data/|\.db$|\.db-|\.jsonl(\.gz)?$|(^|/)backup_|(^|/)\.env|^qa(/|$)|^ux-rules\.md$"'
# The orphan demo branch is a static site whose data/ is the QA seed's invented library, published on purpose.
check "those paths were never committed either" bash -c '! git log --single-worktree --exclude=refs/heads/demo --exclude=refs/remotes/origin/demo --all --name-only --format= | sort -u | grep -nE "(^|/)data/|\.db$|\.jsonl(\.gz)?$|(^|/)backup_|^qa(/|$)|^ux-rules\.md$"'
# finstats moved from a personal account to the finstats organisation, from 2.0.0 on. Every link, badge, image name,
# changelog entry and the app's own Repo link must lead to the new home.
check "every link and image name points at github.com/finstats/finstats and ghcr.io/finstats/finstats" bash -c '! git grep -n -i -E "(github\.com|ghcr\.io|githubusercontent\.com|shields\.io/github(/[a-z-]+)*)(/|%2f|:)[a-z0-9-]+(/|%2f)finstats" | grep -viE "(github\.com|ghcr\.io|githubusercontent\.com|shields\.io/github(/[a-z-]+)*)(/|%2f|:)finstats(/|%2f)finstats"'
# The owner's decision (2026-10-07): no em-dash anywhere, the sentence is rewritten instead. THIRD-PARTY.json holds other
# projects' licence texts as they wrote them, so it is the one file left out.
check "no em-dash in any tracked file (THIRD-PARTY.json's licence texts aside)" bash -c '! git grep -n $'"'"'\xe2\x80\x94'"'"' -- . ":!THIRD-PARTY.json"'
# An id is `1:<what Jellyfin calls it>` since 2.5.0, and an address is compared as text (which page the menu marks, what
# was fetched ahead for a link): a page link that writes the id with encodeURIComponent says /libraries/1%3A… where
# the address itself says /libraries/1:…, one page under two addresses. `idPath` (ids.js) keeps the colon. Requests to
# the API are another matter and may encode as they like.
check "no link to a page spells the colon of an id as %3A (idPath, not encodeURIComponent)" bash -c '! grep -rnE "(href|navigate\(|replaceQuery\()[^,;]*\`/(users|items|libraries|people)/\\\$\{encodeURIComponent\(" ui/src --include=*.ts --include=*.tsx'
# The branches that become the published history: the local ones, or the remote's where a checkout has none (CI).
BRANCHES="$(for b in dev main; do if git rev-parse -q --verify "refs/heads/$b" >/dev/null; then echo "$b"; elif git rev-parse -q --verify "refs/remotes/origin/$b" >/dev/null; then echo "origin/$b"; fi; done | tr '\n' ' ')"
export BRANCHES
# The branches that become the published history, not `--all`, which also sweeps up a deliberate
# local safety branch (a pre-rebase backup) whose commits are exactly the ones being replaced.
check "no LLM attribution in any commit" bash -c '! git log $BRANCHES --format=%B 2>/dev/null | grep -niE "co-authored-by|generated with|noreply@anthropic|🤖"'
# One person, one address. The name may be written longer or shorter (commits made on GitHub's website carry the full
# one, the owner's decision 2026-10-09), so the address is what counts; any other address is a second identity.
check "one commit identity" bash -c '[ "$(git log $BRANCHES --format="%ae%n%ce" | sort -u | wc -l)" = 1 ]'
check "conventional commit subjects" bash -c '! git log $BRANCHES --format=%s | grep -vE "^(feat|fix|docs|chore|refactor|perf|test|style|build|ci)(\([a-z0-9-]+\))?!?: .+"'
# Values from the real install must not appear anywhere in tracked files or commit messages.
check "no value from the live database in tracked files or commit messages" "$T/qa-check" privacy "$ROOT"

# This suite keeps its history in the QA repository, and the same rules apply to it. Skipped where qa/ is not a checkout (a machine that only
# copied the folder), so this never fails for the wrong reason.
QA_REPO="$(git -C "$QA" rev-parse --show-toplevel 2>/dev/null)"
if [ -n "$QA_REPO" ]; then
  echo "The QA repository's history"
  check "no LLM attribution in any commit" bash -c '! git -C "$0" log --format=%B | grep -niE "co-authored-by|generated with|noreply@anthropic|🤖"' "$QA"
  check "one commit identity" bash -c '[ "$(git -C "$0" log --format="%an <%ae>|%cn <%ce>" | sort -u | wc -l)" = 1 ]' "$QA"
  # This suite is public too, so the live database's values may not reach it either.
  if [ -f "$ROOT/data/finstats.db" ]; then check "no value from the live database in this suite's files or commit messages" "$T/qa-check" privacy "$QA_REPO" "$ROOT/data/finstats.db"; fi
  check "conventional commit subjects" bash -c '! git -C "$0" log --format=%s | grep -vE "^(feat|fix|docs|chore|refactor|perf|test|style|build|ci)(\([a-z0-9-]+\))?!?: .+"' "$QA"
  # Not in CI, whose checkouts are of pushed commits and have no branch to compare with.
  [ -n "${CI:-}" ] || check "nothing uncommitted in the QA repository" bash -c '[ -z "$(git -C "$0" status --porcelain)" ]' "$QA"
  # The QA repository is pushed right after finstats, never ahead of it (the owner, 2026-12-18): while finstats' branch
  # has commits GitHub does not, the checks that go with them wait too; once it is pushed, so must they be.
  if [ -z "${CI:-}" ] && git -C "$ROOT" rev-parse -q --verify '@{u}' >/dev/null 2>&1 && [ -z "$(git -C "$ROOT" log '@{u}..' --oneline)" ]; then
    check "finstats is pushed, so the QA repository is too" bash -c '[ -z "$(git -C "$0" log @{u}.. --oneline 2>&1)" ]' "$QA"
  fi
fi

exit $fail
