# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

`qa/` is FinUI's rule checker and test suite: the `finui/` folder of the public QA repository (`../qa`), linked into the
FinUI checkout, which ignores `/qa`.

- **Checks and tests live here, never in FinUI**, and a rule checker is one. Every value in them is invented.
- **Test-first.** A change to FinUI starts with a failing test here (or, for what only a browser shows, in finstats' QA),
  seen to fail for the right reason. Never delete a test to make the bar green.
- `check.mjs` holds FinUI to its rules: `registry.json` is what the files say, every component has its page and its example,
  imports stay inside (React alone from outside, Preact in `site/preact.ts` alone), every colour a token, every class its
  component's, React 19's way of writing, no em-dash, `tsc --noEmit`.
- `test/*.test.mjs` run with `node --test`. Pure rules come through `load('components/ui/<name>.<plan>.ts')` (`test/files.mjs`).
  A component is drawn on a page with `runtime()` and `mount()` (`test/render.mjs`: jsdom, and what it lacks), on Preact or
  with `runtime('react')` on React; nothing else fakes a DOM. jsdom lays nothing out: what depends on sizes, styles or motion
  is for a browser. `every-component.test.mjs` draws every gallery page, example and block on both and compares them.
- `walk.mjs` builds the site, serves it as Pages does (at `/` and under `/finui/`) and walks it in a real browser.
- `test/addresses.mjs` lists the addresses a link may and may not have, for FinStats' own guard as well.
- `run.sh` runs them all, installing FinUI's and this folder's packages (`package.json`: jsdom, puppeteer-core) when missing.
- **Git**: conventional-commit subjects with a scope where one fits (`test(toast):`, `feat(check):`), no LLM attribution of
  any kind, one logical change per commit, one identity. Commits are made in the QA repository; the scope says the check. Never pushed while work is in progress: the QA repository is pushed right after the owner pushes the project it checks, so what GitHub holds of the two matches.
