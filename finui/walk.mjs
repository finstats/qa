// The site in a real browser, as GitHub Pages serves it: plain files and an index.html for a folder, no server behind them,
// at the root of a host (finui.finstats.no) and under a path (finstats.github.io/finui/). Every page is opened, light on a
// desktop and dark on a phone, and nothing may fail: no exception, nothing said to the console, no address without a file,
// no page wider than its window. Then what somebody does there: tries a look, makes a preset, takes it home.
// node qa/walk.mjs
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
const { build } = await from('tools/build-site.mjs');
const { decode, encode, overlay, styleChoice, tokens } = await from('create/preset.ts');
import { read, registry } from './test/files.mjs';
import { from } from './finui.mjs';

const BROWSER = process.env.QA_BROWSER || ['/usr/bin/brave-origin', '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/brave'].find((p) => fs.existsSync(p));
if (!BROWSER) { console.error('✗ no browser to walk the site with (QA_BROWSER names one)'); process.exit(1); }
const presets = JSON.parse(read('create/presets.json'));
const noir = presets.styles.find((s) => s.key === 'noir');
const code = encode(styleChoice(presets, noir));
const BLOCKS = ['calendar', 'chart', 'form', 'list', 'state', 'look', 'page', 'watching', 'dashboard', 'account', 'library', 'phone'];

const site = fs.mkdtempSync(path.join(os.tmpdir(), 'finui-walk-'));
await build(site);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
/** Files alone, under `base`; anything else is a 404, as on Pages. */
const serve = (base) => new Promise((ready) => {
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const file = path.join(site, pathname.startsWith(base) ? decodeURIComponent(pathname.slice(base.length)) : '../nothing', pathname.endsWith('/') ? 'index.html' : '');
    if (!file.startsWith(site) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  server.listen(0, '127.0.0.1', () => ready({ url: `http://127.0.0.1:${server.address().port}${base}`, close: () => server.close() }));
});

const browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-sandbox', '--no-first-run', '--disable-extensions'] });
/** A page of its own storage that keeps what went wrong on it. */
async function visit({ width = 1440, height = 900, dark = false } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width, height });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }]);
  const problems = [];
  page.on('pageerror', (e) => problems.push(`exception: ${e.message}`));
  page.on('console', (m) => { if (['error', 'warn'].includes(m.type())) problems.push(`console: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });
  page.on('requestfailed', (r) => { if (r.failure()?.errorText !== 'net::ERR_ABORTED') problems.push(`failed: ${r.url()}`); });
  return { page, problems, close: () => context.close() };
}
async function until(what, probe, ms = 8000) {
  for (const end = Date.now() + ms; ;) {
    const got = await probe().catch(() => null);
    if (got) return got;
    if (Date.now() > end) throw new Error(`waited for ${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}
/** Presses the control that says `text`. */
const press = (page, selector, text) => until(`"${text}"`, () => page.evaluate((s, t) => { const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim() === t); el?.click(); return !!el; }, selector, text));
const textOf = (page, selector) => page.$eval(selector, (e) => e.textContent.trim());

let failed = 0;
async function check(what, run) {
  try { await run(); console.log(`✔ ${what}`); } catch (e) { failed += 1; console.log(`✖ ${what}\n    ${String(e.message).split('\n').slice(0, 12).join('\n    ')}`); }
}

const routes = ['', '#/components', '#/blocks', '#/foundation', ...registry.components.map((c) => `#/${c.name}`), ...BLOCKS.map((k) => `#/block-${k}`)];

for (const [base, look] of [['/', { width: 1440 }], ['/finui/', { width: 390, height: 844, dark: true }]]) {
  const { url, close } = await serve(base);
  const how = `at ${base}, ${look.width} px${look.dark ? ', dark' : ''}`;
  const v = await visit(look);
  const { page, problems } = v;

  await check(`every page of the gallery, ${how}`, async () => {
    await page.goto(url, { waitUntil: 'networkidle0' });
    const wrong = [];
    for (const route of routes) {
      await page.evaluate((hash) => { location.hash = hash; }, route.slice(1));
      const key = route.replace('#/', '');
      await until(`${route || 'the landing'} to be open`, () => page.evaluate((k) => {
        const open = document.querySelector('.wb-side .is-active')?.getAttribute('href');
        return k && !['components', 'blocks', 'foundation'].includes(k) ? open === `#/${k}` && !!document.querySelector('.demo-play .demo-frame > *') : !open && !!document.querySelector('main h1');
      }, key));
      await new Promise((r) => setTimeout(r, 60));
      const { wide, seen } = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth - innerWidth, seen: document.querySelector('.wb-usage__example > .fui-code-block .fui-code-block__pane')?.textContent }));
      if (wide > 0) wrong.push(`${route}: ${wide} px wider than its window`);
      if (registry.components.some((c) => c.name === key) && seen !== read(`examples/${key}.tsx`)) wrong.push(`${route}: the code shown is not its example`);
      wrong.push(...problems.splice(0).map((p) => `${route}: ${p}`));
    }
    assert.deepEqual([...new Set(wrong)], []);
  });

  await check(`a block’s code is the file that draws it, with its CSS and HTML, inside the window, ${how}`, async () => {
    for (const key of BLOCKS) {
      await page.evaluate((hash) => { location.hash = hash; }, `/block-${key}`);
      await until(`${key}`, () => page.$eval('.wb-side .is-active', (a, k) => a.getAttribute('href') === `#/block-${k}`, key));
      await press(page, '.wb-tools [role=radio]', 'Code');
      await until('its code', () => page.$eval('.wb-area', (e) => e.dataset.tab === 'code'));
      const shown = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth - innerWidth, panes: Object.fromEntries([...document.querySelectorAll('.demo-code pre')].map((e) => [e.dataset.lang, e.textContent])) }));
      assert.equal(shown.panes.tsx, read(`blocks/${key}.tsx`), key);
      assert.match(shown.panes.html, /^<(section|div) class="(fui-card|blk-)/, `${key}: its HTML`);
      assert.ok(shown.panes.css.trim(), `${key}: its CSS, or that there is none`);
      assert.ok(shown.wide <= 0, `${key}: ${shown.wide} px wider than the window`);
    }
    assert.deepEqual(problems.splice(0), []);
  });

  await check(`a chart is reached and read with the keyboard alone, ${how}`, async () => {
    for (const name of ['bar-chart', 'line-chart', 'donut-chart', 'heatmap']) {
      await page.evaluate((hash) => { location.hash = hash; }, `/${name}`);
      await until(`${name}`, () => page.$(`.demo-play .fui-${name}, .demo-play .fui-chart__target`));
      await page.evaluate(() => { document.activeElement.blur(); document.querySelector('.wb-tools [role=radio][aria-checked=true]').focus(); });
      for (let i = 0; i < 6 && !(await page.evaluate(() => document.activeElement.matches('.demo-play .fui-chart__target'))); i++) await page.keyboard.press('Tab');
      const said = () => page.$eval('.fui-tooltip:not([hidden])', (t) => t.textContent).catch(() => '');
      const first = await until(`${name} to say something as it is tabbed to`, said);
      await page.keyboard.press('ArrowLeft');
      await until(`${name} to say the one before`, async () => { const now = await said(); return now && now !== first; });
      await page.evaluate(() => document.activeElement.blur());
    }
    assert.deepEqual(problems.splice(0), []);
  });

  await check(`a look tried on the landing restyles its page, writes the install line and leads to FinUI create, ${how}`, async () => {
    await page.goto('about:blank');
    await page.goto(url, { waitUntil: 'networkidle0' });
    const worn = () => page.$eval('.landing-preview iframe', (f) => ({ drawn: !!f.contentDocument.querySelector('.fui-stat-tile'), accent: f.contentWindow.getComputedStyle(f.contentDocument.documentElement).getPropertyValue('--accent').trim() }));
    const before = await until('the page in its frame', async () => { const w = await worn(); return w.drawn && w; });
    assert.equal(await textOf(page, '.landing-install'), 'curl -fsSL https://finui.finstats.no/install.sh | sh');
    await press(page, '.landing-looks [role=radio]', noir.label);
    await until('another look', async () => (await worn()).accent !== before.accent);
    assert.equal(await textOf(page, '.landing-install'), `curl -fsSL https://finui.finstats.no/install.sh | sh -s -- ${code}`);
    await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), press(page, '.landing-hero a', 'Make it yours')]);
    assert.equal(page.url(), `${url}create/?preset=${code}`);
    assert.equal(await textOf(page, '.create-code'), code, 'FinUI create opens it');
  });

  await check(`FinUI create: a preset in the address is worn, changed, put back and taken home, ${how}`, async () => {
    const token = (name) => page.$eval('iframe.create-frame', (f, n) => f.contentWindow.getComputedStyle(f.contentDocument.documentElement).getPropertyValue(n).trim(), name);
    await until('every block', () => page.$eval('iframe.create-frame', (f) => f.contentDocument.querySelectorAll('.pv-masonry > *').length > 40));
    const plain = (css) => css.replace(/\s+/g, '').toLowerCase();
    const own = new Map(tokens(presets, decode(presets, code)));
    const [name, value] = [...own].find(([, v]) => !v.includes('('));
    assert.equal(plain(await token(name)), plain(value), `${name} in the preview`);
    const fonts = await page.$eval('iframe.create-frame', async (f) => { await f.contentDocument.fonts.ready; return [...f.contentDocument.fonts].filter((x) => x.status === 'error').map((x) => x.family); });
    assert.deepEqual(fonts, [], 'fonts that did not load');

    await press(page, '.create-top [role=radio]', 'Both');
    await until('two previews', async () => (await page.$$('iframe.create-frame')).length === 2);
    await until('both drawn', () => page.$$eval('iframe.create-frame', (fs) => fs.every((f) => f.contentDocument.querySelector('.pv'))));
    await page.$$eval('iframe.create-frame', ([first]) => { first.dispatchEvent(new PointerEvent('pointerenter')); first.contentWindow.scrollTo(0, 400); });
    await until('the other to follow', () => page.$$eval('iframe.create-frame', ([, second]) => second.contentWindow.scrollY === 400));

    await press(page, '.create-panel button', 'Take it home');
    await until('the command', () => page.$eval('.fui-modal .create-install__pane:not([hidden])', (p, c) => p.textContent.includes(`install.sh | sh -s -- ${c}`), code));
    await press(page, '.fui-modal [role=radio]', 'Tokens only');
    assert.equal(await page.$eval('.fui-modal .create-install__pane:not([hidden]) pre', (p) => p.textContent), overlay(presets, decode(presets, code)));
    await page.keyboard.press('Escape');
    await until('the dialog to go', async () => !(await page.$('.fui-modal')));

    await press(page, '.create-panel button', 'Reset');
    await until('the defaults', async () => /^0+$/.test(await textOf(page, '.create-code')));
    await until('its code in the address', async () => /\?preset=0+$/.test(page.url()));
    await press(page, '.create-panel button', 'Open preset');
    await until('the field, with the focus', () => page.evaluate(() => document.activeElement.id === 'create-open'));
    await page.keyboard.type('zz!');
    await page.keyboard.press('Enter');
    await until('why not', () => page.$eval('.fui-modal [role=alert], .fui-modal .fui-field__error', (e) => e.textContent.includes('names no preset')));
    await page.$eval('#create-open', (e) => e.select());
    await page.keyboard.type(`curl -fsSL https://finui.finstats.no/install.sh | sh -s -- ${code}`);
    await page.keyboard.press('Enter');
    await until('the preset', async () => (await textOf(page, '.create-code')) === code);
  });

  await check(`a theme chosen in FinUI create is the gallery’s too, ${how}`, async () => {
    const other = look.dark ? 'light' : 'dark';
    await page.focus('.fui-theme-switch');
    await page.keyboard.press(other === 'light' ? 'Home' : 'End');
    await until(`the ${other} theme`, () => page.evaluate((t) => document.documentElement.dataset.theme === t, other));
    await page.goto(`${url}#/button`, { waitUntil: 'networkidle0' });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), other);
    assert.equal(await page.$eval('.demo-play .demo-frame', (f) => getComputedStyle(f).colorScheme), other);
    assert.deepEqual(problems.splice(0), []);
  });
  await v.close();
  close();
}

await browser.close();
fs.rmSync(site, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
