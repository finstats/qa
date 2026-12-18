# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

`qa/` is FinMotion's test suite: the `finmotion/` folder of the public QA repository (`../qa`), linked into the FinMotion
checkout, which ignores `/qa`.

- **Tests live here, never in FinMotion.** Every value in them is invented.
- **Test-first.** Every change to FinMotion starts with a failing test here (or, for what only a browser shows, in
  a `*-browser.test.mjs`), seen to fail for the right reason, then the code. Prove a new test fails against the fault
  it is about; never delete a test to make the bar green.
- `test/*.test.mjs`, `node --test`; each imports FinMotion from `FINMOTION_DIR` or the folder above. `run.sh` runs the
  rule checker and the tests. `*-browser.test.mjs` run in `test/lab/`'s page, each test on Preact and on React 19: look at
  frames and at what is moving, never only at the end, and redraw the component while it moves.
- **Git**: conventional-commit subjects with a scope where one fits (`test(core):`, `test(toggle):`), no LLM attribution of
  any kind, one logical change per commit, one identity. Commits are made in the QA repository; the scope says the test. Never pushed while work is in progress: the QA repository is pushed right after the owner pushes the project it checks, so what GitHub holds of the two matches.
