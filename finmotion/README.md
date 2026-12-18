# FinMotion QA

FinMotion's tests, the `finmotion/` folder of the QA repository. FinMotion ignores `/qa`; after `link.sh` (at the top of
this repository) `finmotion/qa` is a link to this folder, and the tests live here rather than in FinMotion.

## Running it

```sh
qa/run.sh          # FinMotion's rule checker (check.mjs), then every test in test/
qa/run.sh test     # the tests only
```

Tests import FinMotion from the folder above (`FINMOTION_DIR` points them elsewhere; FinUI is `../finui` beside it, or
`FINUI_DIR`). They need FinMotion's `npm ci` first.

The `*-browser.test.mjs` files drive a real browser (`QA_BROWSER`, else `/usr/bin/brave-origin`) with puppeteer-core, from
`qa/node_modules` or `../finstats/qa/node_modules`, on ports 9335 to 9337. `test/lab/` is the page they run in: FinUI's real
components wearing FinMotion, once on Preact and once on React 19. They are about what React may do to a part: redraw what it
moves at any moment. finstats' QA looks at FinMotion again in its browser stage, where finstats wears it, and its `finmotion`
stage runs this suite.
