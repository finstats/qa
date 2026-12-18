# FinUI QA

FinUI's rule checker and tests, the `finui/` folder of the QA repository. FinUI ignores `/qa`; after `link.sh` (at the top
of this repository) `finui/qa` is a link to this folder, and the checks and tests live here rather than in FinUI.

## Running it

```sh
qa/run.sh          # the rule checker (check.mjs), every test in test/, and a walk of the built site in a browser
qa/run.sh test     # the tests only
qa/run.sh walk     # the walk only (QA_BROWSER names a browser; else Brave or Chromium)
```

The checker reads FinUI from the folder above (`FINUI_DIR` points it elsewhere); the tests and the walk always do. FinUI's and
this folder's packages are installed the first time.

Finstats' QA `finui` stage runs this suite, holds
finstats' copy of FinUI to FinUI's files, and walks the gallery and FinUI create in a browser.
