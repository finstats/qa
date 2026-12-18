<p align="center"><img src="logo.svg" width="88" height="88" alt=""></p>

# Quality Assurance

The test suites of [FinStats](https://github.com/finstats/finstats), [FinUI](https://github.com/finstats/finui) and
[FinMotion](https://github.com/finstats/finmotion): one folder each. The projects themselves carry their code and their
unit tests; everything that checks them from outside (an endpoint, a page in a real browser, the image as a stranger
runs it, a rule over the whole source) lives here.

| folder | what it checks | run it |
|---|---|---|
| [`finstats/`](finstats/README.md) | the release gate: static rules, the API, permissions, the live socket, wrong data from Jellyfin, upgrades, every page in a browser, the Docker image | `finstats/qa/run.sh` |
| [`finui/`](finui/README.md) | FinUI's rule checker, its tests, and a walk of the built site | `finui/qa/run.sh` |
| [`finmotion/`](finmotion/README.md) | FinMotion's rule checker and tests, in a real browser on Preact and React 19 | `finmotion/qa/run.sh` |

## Setting it up

Clone this repository beside the projects, then link each project's `qa/` to its folder here:

```sh
mkdir fin && cd fin
git clone https://github.com/finstats/finstats.git
git clone https://github.com/finstats/finui.git
git clone https://github.com/finstats/finmotion.git
git clone https://github.com/finstats/qa.git
qa/link.sh                 # finstats/qa -> ../qa/finstats, finui/qa -> ../qa/finui, finmotion/qa -> ../qa/finmotion
```

Each project ignores `/qa`, so the link is never committed there. A suite finds its project through that link (or, run
from here, beside this repository), and the FinStats suite finds FinUI and FinMotion beside FinStats. `FINUI_DIR`,
`FINMOTION_DIR` and `QA_ROOT` point them elsewhere. Only the projects a suite checks need to be there: FinUI's suite
needs FinUI alone.

Each folder's README says what it needs (a Rust toolchain, Node 22+, a Chromium-family browser, Docker for the image
stage) and how its checks are written.

## Rules

- **Every value in here is invented.** Names, titles, addresses, keys and device names come from the generators and the
  pretend servers, never from a real Jellyfin, a real export or a real network. FinStats' static stage reads a live
  database, when a checkout has one, and fails if any of its values appears in a tracked file or commit message here.
- **Test-first.** A change to a project starts with a check here (or a unit test there) seen to fail for the right
  reason. A bug fixed gets the check that would have caught it. A check is never deleted to make the bar green.
- **Pushing follows the projects**: nothing here is pushed while work is in progress. When a project is pushed to
  GitHub, the commits that check it are pushed right after, so the checks on GitHub match the code there. A check that
  shows an embargoed security finding waits until its fix is released.
- **Commits**: conventional subjects with the folder's stage or check as the scope (`test(api):`, `fix(socket):`,
  `feat(check):`), one logical change each, and no AI attribution of any kind.
- Run logs, generated data, installed packages and built tools are not committed; each folder's `.gitignore` says which.

GPL-3.0-only, like the projects (`LICENSE`).
