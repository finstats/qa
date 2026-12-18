// FinUI, the components finstats is built from, in the FinUI repository (../finui beside finstats, or FINUI_DIR):
// its own checks and tests, that finstats is built with it, and the gallery and FinUI create in a real browser,
// on the site its pages workflow builds (tools/build-site.mjs), served as GitHub Pages serves it: static files, no
// server behind them. Nothing here needs a finstats instance.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';
import { check, assert, eq, section, finish } from './lib.mjs';
import { pinned } from './pinned.mjs';
import { ROOT } from './root.mjs';

const FINSTATS = ROOT;
const DIR = path.resolve(process.env.FINUI_DIR || path.join(FINSTATS, '../finui'));
const PORT = Number(process.env.QA_FINUI_PORT || 8720);
const SITE = `http://127.0.0.1:${PORT}`;
const BROWSER = process.env.QA_BROWSER || ['/usr/bin/brave-origin', '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/brave'].find((p) => fs.existsSync(p));
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
if (!fs.existsSync(path.join(DIR, 'registry.json'))) { console.log(`  no FinUI checkout at ${DIR} (clone github.com/finstats/finui beside finstats, or set FINUI_DIR)`); process.exit(1); }
const registry = JSON.parse(read('registry.json'));
const presets = JSON.parse(read('create/presets.json'));

// The site, built as the pages workflow builds it: what the drift check compares finstats' generated files with, and
// what the browser walks below.
const SITE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'finui-site-'));
await (await import(path.join(DIR, 'tools/build-site.mjs'))).build(SITE_DIR);

section('FinUI repository');
// FinUI's rule checker and tests are its QA (finui/qa, a private repository of their own): never in FinUI, which is public.
await check('its own QA passes (finui/qa/run.sh): the registry matches the files, every colour a token, every class its component’s, the presets and the installer', async () => {
  const run = path.join(DIR, 'qa/run.sh');
  assert(fs.existsSync(run), `no FinUI QA at ${run} (clone the QA repository into finui/qa)`);
  const r = spawnSync('bash', [run], { encoding: 'utf8', env: { ...process.env, FINUI_DIR: DIR } });
  assert(r.status === 0, (r.stdout.split('\n').filter((l) => /✖|✗|not ok/.test(l)).join('\n') || r.stderr).slice(0, 2000));
});
await check('its checks and tests are not in what it publishes: the repository ignores qa/ and has no test/ or tools/check.mjs', async () => {
  for (const f of ['test', 'tools/check.mjs']) assert(!fs.existsSync(path.join(DIR, f)), `${DIR}/${f} exists`);
  const r = spawnSync('git', ['-C', DIR, 'check-ignore', '-q', 'qa/run.sh'], { encoding: 'utf8' });
  assert(r.status === 0, 'FinUI does not ignore qa/');
});
await check('finstats is built with this FinUI: Cargo.lock names the commit checked out here, which is pushed, and nothing is changed on top of it', async () => {
  const { built, here, dirty, pushed, patched } = pinned(FINSTATS, DIR, 'finui');
  assert(!fs.existsSync(path.join(FINSTATS, 'web/assets/finui')), 'a copy of FinUI in web/');
  if (patched) return patched;
  eq(built, here, 'the commit finstats is built with and the one in the FinUI checkout (push FinUI, then name it in Cargo.toml)');
  eq(dirty, '', 'changes in FinUI that are not committed');
  assert(pushed, `${here} is not on GitHub: nobody else can build finstats`);
});
await check('every font a preset or base.css names is finstats’ too, the very file FinUI ships (finstats keeps them in assets/fonts)', async () => {
  const named = new Set([...read('base.css').matchAll(/fonts\/([A-Za-z0-9._-]+)/g)].map((m) => m[1]));
  for (const f of fs.readdirSync(path.join(DIR, 'p'), { recursive: true }).filter((x) => x.endsWith('.css'))) for (const m of read(`p/${f}`).matchAll(/fonts\/([A-Za-z0-9._-]+)/g)) named.add(m[1]);
  const fontsDiffer = [...named].filter((f) => !fs.existsSync(path.join(FINSTATS, 'web/assets/fonts', f)) || !fs.readFileSync(path.join(FINSTATS, 'web/assets/fonts', f)).equals(fs.readFileSync(path.join(DIR, 'fonts', f))));
  assert(!fontsDiffer.length, `fonts finstats does not ship as FinUI does: ${fontsDiffer.join(', ')}`);
});

section('finstats on FinUI and FinMotion');
// finstats' pages name FinUI's classes, FinMotion's fm- classes and both libraries' tokens. A name either library drops
// leaves a page unstyled or still without a word: no error, and every test in both repositories still green.
const MOTION = path.resolve(process.env.FINMOTION_DIR || path.join(FINSTATS, '../finmotion'));
const motionReg = JSON.parse(fs.readFileSync(path.join(MOTION, 'registry.json'), 'utf8'));
const textOf = (root, files) => files.filter((f) => /\.(css|tsx?)$/.test(f)).map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
const library = textOf(DIR, [...registry.foundation, ...registry.components.flatMap((c) => c.files)]);
const motionText = textOf(MOTION, [...motionReg.foundation, ...[...motionReg.parts, ...(motionReg.components || [])].flatMap((p) => p.files)]);
const own = (() => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []));
  return [...walk(path.join(FINSTATS, 'ui/src')), ...['web/assets/app.css', 'web/index.html', 'web/public.html'].map((f) => path.join(FINSTATS, f))]
    .map((f) => fs.readFileSync(f, 'utf8')).join('\n');
})();
const classes = (s, prefix) => new Set([...s.matchAll(new RegExp(`(?<![\\w-])${prefix}[a-z0-9]+(?:-[a-z0-9]+)*(?:__[a-z0-9-]+)?(?:--[a-z0-9-]+)?`, 'g'))].map((m) => m[0]));
// Defined where declared (`--x:`), registered (`@property --x`) or set from script (`setProperty('--x'`, `'--x':`); a name
// ending in a dash is the head of a template (`--wire-${i}`).
const defined = (s) => new Set([...s.matchAll(/@property\s+(--[a-z0-9-]*[a-z0-9])|['"](--[a-z0-9-]*[a-z0-9])['"]\s*[:,]|(?<![\w-])(--[a-z0-9-]*[a-z0-9])\s*:/g)].map((m) => m[1] || m[2] || m[3]));
const readsOf = (s) => new Set([...s.matchAll(/var\(\s*(--[a-z0-9-]*[a-z0-9])(?![\w$-])/g)].map((m) => m[1]));
await check('every FinUI class finstats names is one FinUI has, and every fm- class one FinMotion has', async () => {
  for (const [prefix, theirs, who] of [['fui-', library, 'FinUI'], ['fm-', motionText, 'FinMotion']]) {
    const known = classes(theirs, prefix);
    const gone = [...classes(own, prefix)].filter((c) => !known.has(c));
    assert(!gone.length, `finstats names classes ${who} does not have: ${gone.join(', ')}`);
  }
});
// A preset's option only overrides: somebody who chose none is sent no option at all, so it cannot be what defines a token.
await check('every token finstats reads is defined for everybody: by FinUI, FinMotion or finstats itself, never only by a preset', async () => {
  const known = new Set([...defined(library), ...defined(motionText), ...defined(own)]);
  const unknown = [...readsOf(own)].filter((t) => !known.has(t));
  assert(!unknown.length, `read and never defined: ${unknown.join(', ')}`);
});
// The patch notes count what FinUI has; a note in the release being made must still be true of what ships.
await check('the release in the making counts FinUI as it is: its icons, its styles and its font families', async () => {
  const log = fs.readFileSync(path.join(FINSTATS, 'CHANGELOG.md'), 'utf8');
  const top = log.slice(log.indexOf('\n## ['), log.indexOf('\n## [', log.indexOf('\n## [') + 1));
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const tens = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  const number = (w) => (/^\d+$/.test(w) ? Number(w) : words.includes(w) ? words.indexOf(w) : (([t, u]) => tens[t] + (u ? words.indexOf(u) : 0))(w.split('-')));
  const { iconNames } = await (await import(path.join(DIR, 'tools/bundle.mjs'))).load('lib/icons.ts');
  const faces = fs.readdirSync(path.join(SITE_DIR, 'p'), { recursive: true }).filter((f) => f.endsWith('.css')).flatMap((f) => [...fs.readFileSync(path.join(SITE_DIR, 'p', f), 'utf8').matchAll(/font-family:\s*"([^"]+)"/g)].map((m) => m[1]));
  const claims = [
    [/\*\*More icons in FinUI\*\*: (\d+) now/, iconNames().length, 'icons'],
    [/\*\*Styles\*\*: ([a-z-]+) whole looks/, (presets.styles || []).length, 'styles'],
    [/\*\*Fonts\*\*: ([a-z-]+) open-licensed families/, new Set(faces).size, 'font families'],
  ];
  for (const [re, actual, what] of claims) {
    const m = top.match(re);
    if (m) eq(number(m[1]), actual, `the notes count ${m[1]} ${what}; FinUI has ${actual}`);
  }
});

// The site, served as Pages serves it: files, an index.html for a folder.
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.txt': 'text/plain' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, SITE).pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(SITE_DIR, path.normalize(p));
  if (!f.startsWith(SITE_DIR + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const browser = await puppeteer.launch({ executablePath: BROWSER, headless: 'new', args: ['--no-first-run', '--disable-extensions', '--no-sandbox'] });
async function open(width = 1440, height = 900) {
  const ctx = await browser.createBrowserContext(); const page = await ctx.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  const problems = [];
  page.on('pageerror', (e) => problems.push('exception: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) problems.push(`${r.status()} ${r.url().replace(SITE, '')}`); });
  return { page, problems, close: () => ctx.close() };
}
async function until(probe, what, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    let got; try { got = await probe(); } catch { got = false; }
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}
const go = async (s, route) => { s.problems.length = 0; await s.page.goto(SITE + route, { waitUntil: 'networkidle0', timeout: 30000 }); };
const clickText = (page, sel, text) => page.evaluate((sel, text) => [...document.querySelectorAll(sel)].find((b) => b.textContent.includes(text)).click(), sel, text);

section('FinUI gallery');
const s = await open(); const { page } = s;
const BLOCK_KEYS = ['calendar', 'chart', 'form', 'list', 'state', 'look', 'page', 'watching', 'dashboard', 'account', 'library', 'phone'];
await check('the landing: FinUI and its sections in one bar, a page you restyle with a look and the line that installs that look, all in one screen, and every block and component a click away', async () => {
  await go(s, '/');
  eq(await until(() => page.$eval('.fui-top-bar__brand', (e) => e.textContent.trim()), 'the brand'), 'FinUI', 'the site says FinUI as it is written');
  eq(await page.$$eval('.fui-top-bar__nav a', (as) => as.map((a) => a.textContent.trim())), ['Components', 'Blocks', 'Foundation', 'Create', 'FinMotion', 'GitHub'], 'the sections, in one bar');
  assert(await page.$('.fui-top-bar__nav a[href$="create/"]'), 'the bar leads to FinUI create');
  // FinMotion is a project of its own with a site of its own: the bar leads there, beside GitHub, as a way on.
  eq(await page.$eval('.fui-top-bar__nav a[href*="finmotion"]', (a) => a.getAttribute('href')), 'https://finmotion.finstats.no/', 'the bar leads to FinMotion\'s site');
  const preview = () => page.$eval('.landing-preview iframe', (f) => ({ drawn: !!f.contentDocument?.querySelector('.fui-stat-tile'), preset: f.contentDocument?.querySelector('style[data-preset]')?.textContent || '' }));
  await until(async () => (await preview()).drawn, 'the page to restyle, drawn with FinUI');
  eq((await preview()).preset, '', 'it opens in FinUI as it ships');
  const line = () => page.$eval('.landing-install', (e) => e.textContent);
  const before = await line();
  await clickText(page, '.landing-looks [role=radio]', 'Noir');
  await until(async () => (await preview()).preset.includes(':root'), 'a look to restyle the page');
  const after = await line();
  assert(after !== before && /install\.sh \| sh -s -- [0-9a-z]+/.test(after), `the install line takes the look’s code: ${after}`);
  const bottom = await page.$eval('.landing-hero', (e) => e.getBoundingClientRect().bottom);
  assert(bottom <= 900, `the page to restyle, the looks and the install line do not fit one screen (to ${Math.round(bottom)} px of 900)`);
  const links = await page.$$eval('main a[href^="#/"]', (as) => as.map((a) => a.getAttribute('href')));
  for (const c of registry.components) assert(links.includes(`#/${c.name}`), `the landing does not lead to ${c.name}`);
  for (const b of BLOCK_KEYS) assert(links.includes(`#/block-${b}`), `the landing does not lead to the ${b} block`);
  await go(s, '/#/foundation');
  await until(() => page.$$('.demo-icons .demo-icon').then((x) => x.length > 40), 'every icon');
  await clickText(page, '[role=radio]', 'Both themes');
  await until(async () => { const sc = await page.$$eval('.demo-frame', (fs) => fs.map((f) => getComputedStyle(f).colorScheme)); return sc.includes('light') && sc.includes('dark'); }, 'frames in both themes');
  await clickText(page, '[role=radio]', '360');
  await until(() => page.$('.demo-frame.is-phone'), 'the phone-width frame');
  eq(await page.$eval('.demo-frame.is-phone', (f) => Math.round(f.getBoundingClientRect().width)), 360, 'a phone is 360 px wide here');
  await clickText(page, '[role=radio]', 'Page theme');
  assert(!s.problems.length, s.problems.join('\n'));
});
await check('the site and FinUI create wear one bar, FinUI’s top-bar, marking where you are', async () => {
  for (const [route, here] of [['/#/components', 'Components'], ['/#/block-chart', 'Blocks'], ['/#/foundation', 'Foundation'], ['/create/', 'Create']]) {
    await go(s, route);
    await until(() => page.$('.fui-top-bar .fui-top-bar__link.is-active'), `${route}: the bar`);
    eq(await page.$$eval('.fui-top-bar__link', (as) => as.map((a) => a.textContent.trim())), ['Components', 'Blocks', 'Foundation', 'Create', 'FinMotion', 'GitHub'], `${route}: the same sections`);
    eq(await page.$eval('.fui-top-bar__link.is-active', (a) => a.textContent.trim()), here, `${route}: marks where you are`);
  }
  assert(!s.problems.length, s.problems.join('\n'));
});
await check('a component or a block is a workbench: the example, its switches and every entry of its kind on one screen, in the page’s theme until both themes or 360 px are asked for', async () => {
  for (const [route, list] of [['/#/button', 'component'], ['/#/data-table', 'component'], ['/#/block-calendar', 'block'], ['/#/block-page', 'block']]) {
    await go(s, route);
    await until(() => page.$('.demo-play .demo-frame'), `${route}: its example`);
    const schemes = await page.$$eval('.demo-play .demo-frame', (fs) => fs.map((f) => getComputedStyle(f).colorScheme));
    eq(schemes, ['light'], `${route}: one example, in the page’s theme`);
    const box = (sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
    const ex = await box('.demo-play .demo-frame'), sw = await box('.demo-play__controls');
    assert(ex.top < 900 && ex.bottom <= 901, `${route}: the example runs past the screen (${Math.round(ex.top)}–${Math.round(ex.bottom)})`);
    assert(sw.bottom <= 901, `${route}: its switches run past the screen (${Math.round(sw.bottom)})`);
    // The list of its kind scrolls in itself, never with the page: the last entry is reached without leaving the example.
    const nav = await box('.fui-sections__nav');
    assert(nav.bottom <= 901, `${route}: the list runs past the screen (${Math.round(nav.bottom)})`);
    const kinds = await page.$$eval('.fui-sections__link', (as) => as.map((a) => a.getAttribute('href')));
    if (list === 'block') eq(kinds, BLOCK_KEYS.map((b) => `#/block-${b}`), `${route}: the list is the blocks`);
    else eq(kinds.length, registry.components.length, `${route}: the list is the components`);
    await clickText(page, '[role=radio]', 'Both themes');
    await until(async () => (await page.$$eval('.demo-play .demo-frame', (fs) => fs.map((f) => getComputedStyle(f).colorScheme)).then((x) => x.join())) === 'light,dark', `${route}: both themes side by side`);
    await clickText(page, '[role=radio]', 'Page theme');
  }
  // The list of components fits the screen as it is: two columns, nothing to scroll. A field on top narrows it.
  await go(s, '/#/button');
  const fits = await page.$eval('.fui-sections__nav', (n) => [n.scrollHeight, n.clientHeight, Math.round(n.getBoundingClientRect().bottom)]);
  assert(fits[0] <= fits[1] + 1 && fits[2] <= 900, `the list of components scrolls or runs past the screen (${fits.join(' / ')})`);
  const finder = await until(() => page.$('.wb-find input'), 'a field to find a component in the list');
  await finder.type('data');
  const left = () => page.$$eval('.fui-sections__link', (as) => as.filter((a) => a.getClientRects().length).map((a) => a.textContent.trim()));
  await until(async () => (await left()).join() === 'Data table', 'typing narrows the list to what it names');
  await page.keyboard.press('Enter');
  await until(() => page.evaluate(() => location.hash === '#/data-table'), 'Enter to open the first that is left');
  await until(async () => (await left()).length === registry.components.length, 'the whole list back on the page it opened');
  // In the dark the page's theme is the dark one.
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await go(s, '/#/chip'); await page.reload({ waitUntil: 'networkidle0' });
  await until(async () => (await page.$$eval('.demo-play .demo-frame', (fs) => fs.map((f) => getComputedStyle(f).colorScheme))).join() === 'dark', 'the example in the dark with the page');
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  assert(!s.problems.length, s.problems.join('\n'));
});
// Every component FinUI is meant to have, listed here before it is built: a missing one is red until it exists.
const FINUI = ['button', 'card', 'chip', 'badge', 'empty', 'error', 'spinner', 'skeleton', 'field', 'toggle', 'segmented', 'combobox', 'copy', 'stat-tile', 'facts', 'meter', 'poster', 'avatar', 'pagination', 'setting-row', 'sections', 'page-header', 'modal', 'data-table', 'rank-list', 'media-card', 'tooltip', 'theme-switch', 'calendar'];
await check('every component meets the contract in the gallery: examples in both themes and at 360 px, every control named, a visible focus ring', async () => {
  const have = registry.components.map((c) => c.name);
  const missing = FINUI.filter((n) => !have.includes(n));
  assert(!missing.length, `not in FinUI yet: ${missing.join(', ')}`);
  for (const name of have) {
    await go(s, `/#/${name}`);
    const view = (v) => clickText(page, '[role=radio]', v);
    await until(() => page.$('.demo-example .demo-frame'), `${name}: an example`);
    await view('Both themes');
    await until(() => page.$$('.demo-example .demo-frame').then((f) => f.length === 2), `${name}: both themes`);
    const frames = await page.$$eval('.demo-example .demo-frame', (fs) => fs.map((f) => getComputedStyle(f).colorScheme));
    assert(frames.includes('light') && frames.includes('dark'), `${name}: examples in both themes`);
    const unnamed = await page.$$eval('.demo-frame button, .demo-frame a[href], .demo-frame input, .demo-frame select, .demo-frame [role=switch], .demo-frame [tabindex]', (els) => els
      .filter((e) => e.getClientRects().length && !(e.textContent.trim() || e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.title || e.placeholder || (e.id && document.querySelector(`label[for="${e.id}"]`)) || e.closest('label')))
      .map((e) => e.outerHTML.slice(0, 80)));
    assert(!unnamed.length, `${name}: controls without a name: ${unnamed.join(' | ')}`);
    const first = await page.$('.demo-frame.is-light button, .demo-frame.is-light a[href], .demo-frame.is-light [tabindex="0"], .demo-frame.is-light input');
    if (first) {
      await first.focus(); await page.keyboard.press('Tab'); await page.keyboard.down('Shift'); await page.keyboard.press('Tab'); await page.keyboard.up('Shift');
      const ring = await page.evaluate(() => { const st = getComputedStyle(document.activeElement); return st.outlineStyle !== 'none' && parseFloat(st.outlineWidth) >= 2 || st.boxShadow !== 'none'; });
      assert(ring, `${name}: the focused control shows no ring`);
      // What has the focus may show more of itself (a chart its tooltip); the switches are compared at rest.
      await page.evaluate(() => document.activeElement && document.activeElement.blur());
    }
    // One example to play with, not a row of fixed ones: switches turn its features on, a choice picks its variant, and
    // every one of them changes what is drawn.
    const play = await until(() => page.$('.demo-play'), `${name}: an example to play with`);
    const controls = await play.$$('.demo-play__control');
    assert(controls.length >= 1, `${name}: nothing to switch on`);
    const drawn = () => page.$eval('.demo-play .demo-frame.is-light', (f) => f.innerHTML.replace(/ (?:id|for)="[^"]*"| aria-(labelledby|describedby|controls|activedescendant)="[^"]*"/g, ''));
    for (const control of controls) {
      const what = await control.evaluate((c) => c.dataset.control);
      const switches = await control.$$('[role=switch]');
      const radios = await control.$$('[role=radio]');
      for (const r of switches) {
        const before = await drawn();
        await r.click();
        await until(async () => (await drawn()) !== before, `${name}: ${what} changes the example`);
        await r.click();   // and back, so the next control is tried on the example as it opens
        await until(async () => (await drawn()) === before, `${name}: ${what} switched back gives the example back`);
      }
      for (const r of radios.slice(1)) {
        const before = await drawn();
        await r.click();
        await until(async () => (await drawn()) !== before, `${name}: ${what} changes the example`);
        await radios[0].click();
        await until(async () => (await drawn()) === before, `${name}: ${what} back to the first gives the example back`);
      }
    }
    await view('360');
    await until(() => page.$('.demo-frame.is-phone'), `${name}: the phone frame`);
    eq(await page.$$eval('.demo-frame.is-phone', (fs) => fs.filter((f) => f.scrollWidth > f.clientWidth + 1).length), 0, `${name}: something is wider than 360 px`);
    await view('Page theme');
    assert(!s.problems.length, `${name}: ${s.problems.join('\n')}`);
  }
});
await check('animated icons: every icon still and moving (at rest the static icon, then its act, drawn out and drawn in again)', async () => {
  await go(s, '/#/foundation');
  await until(() => page.$('.demo-frame.is-light .demo-icon__moving svg'), 'the icons, still and moving');
  // Each moving icon is held at points of its cycle, every shape at the same point of its own (a shape may start a little
  // after the one before it), and what is drawn is read.
  const wrong = await page.evaluate(() => {
    const out = [];
    const tiles = [...document.querySelectorAll('.demo-frame.is-light .demo-icon')];
    const at = (svg, f) => {
      const shapes = [...svg.children];
      for (const a of svg.getAnimations({ subtree: true })) { const t = a.effect.getTiming(); a.pause(); a.currentTime = t.delay + f * t.duration; }
      return shapes.map((el) => {
        const cs = getComputedStyle(el), m = new DOMMatrix(cs.transform === 'none' ? undefined : cs.transform);
        return { act: el.dataset.act || null, dash: parseFloat(cs.strokeDashoffset), opacity: parseFloat(cs.opacity), still: m.isIdentity || [m.a - 1, m.b, m.c, m.d - 1, m.e, m.f].every((v) => Math.abs(v) < 1e-3) };
      });
    };
    for (const li of tiles) {
      const name = li.dataset.icon, still = li.querySelector('.demo-icon__still svg'), moving = li.querySelector('.demo-icon__moving svg');
      if (!still || !moving) { out.push(`${name}: not both a still and a moving icon`); continue; }
      if (still.getAnimations({ subtree: true }).length) out.push(`${name}: the still icon moves`);
      if (moving.children.length !== still.children.length) out.push(`${name}: the moving icon is not the same icon`);
      if (!moving.getAnimations({ subtree: true }).length) { out.push(`${name}: the moving icon does not move`); continue; }
      if (!at(moving, 0.02).every((p) => Math.abs(p.dash) < 1e-3 && p.opacity > .99 && p.still)) out.push(`${name}: at rest it is not the static icon`);
      if (![0.1, 0.16, 0.22, 0.3, 0.38, 0.45].some((f) => at(moving, f).some((p) => p.act && (!p.still || p.opacity < .9 || Math.abs(p.dash) > .05)))) out.push(`${name}: nothing of it moves in its act`);
      if (!at(moving, 0.73).every((p) => Math.abs(p.dash) >= 1)) out.push(`${name}: not drawn out by the end of its cycle`);
      if (!at(moving, 0.86).some((p) => p.dash > 0.02 && p.dash < 1)) out.push(`${name}: not drawn in again`);
    }
    return { wrong: out, tiles: tiles.length };
  });
  assert(wrong.tiles >= 70, `${wrong.tiles} icons in the foundation`);
  assert(!wrong.wrong.length, wrong.wrong.join('\n'));
  // What two of them say they do: refresh turns about its centre, download's arrow goes down into its tray.
  const pose = (name, f, i) => page.evaluate((n, f, i) => {
    const svg = document.querySelector(`.demo-frame.is-light .demo-icon[data-icon="${n}"] .demo-icon__moving svg`);
    for (const a of svg.getAnimations({ subtree: true })) { const t = a.effect.getTiming(); a.pause(); a.currentTime = t.delay + f * t.duration; }
    const m = new DOMMatrix(getComputedStyle(svg.children[i]).transform);
    return { turned: Math.round(Math.atan2(m.b, m.a) * 180 / Math.PI), down: m.f };
  }, name, f, i);
  assert(Math.abs((await pose('refresh', 0.2, 0)).turned) > 20, 'refresh turns');
  // As one: a refresh whose arrowheads turned a moment after their arcs came apart as it spun.
  for (const f of [0.12, 0.2, 0.3, 0.4]) {
    const angles = await Promise.all([0, 1, 2, 3].map(async (i) => (await pose('refresh', f, i)).turned));
    assert(angles.every((a) => a === angles[0]), `refresh at ${f}: its parts turned ${angles.join(', ')} degrees, not as one`);
  }
  eq((await pose('download', 0.12, 0)).down, (await pose('download', 0.12, 1)).down, 'download’s shaft and head go down together');
  assert((await pose('download', 0.12, 0)).down > 2, 'download’s arrow goes down');
  eq((await pose('download', 0.12, 2)).down, 0, 'download’s tray stays');
  // Still, as asked: reduced motion, and a preset's Motion: Off (a cycle of 0s), leave the static icon.
  const drawnStill = () => page.evaluate(() => [...document.querySelectorAll('.demo-frame.is-light .demo-icon__moving svg > *')].every((el) => {
    const cs = getComputedStyle(el);
    return Math.abs(parseFloat(cs.strokeDashoffset)) < 1e-3 && (cs.transform === 'none' || new DOMMatrix(cs.transform).isIdentity) && parseFloat(cs.opacity) > .99;
  }));
  await page.evaluate(() => document.documentElement.style.setProperty('--icon-cycle', '0s'));   // where a preset sets it
  await until(drawnStill, 'Motion: Off, every icon drawn and still');
  await page.evaluate(() => document.documentElement.style.removeProperty('--icon-cycle'));   // a hash route keeps the page, and this with it
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await go(s, '/#/foundation');
  await until(() => page.$('.demo-frame.is-light .demo-icon__moving svg'), 'the icons again');
  eq(await page.evaluate(() => document.getAnimations().filter((a) => a.effectTarget?.closest?.('.fui-animated-icon')).length), 0, 'with reduced motion nothing moves');
  assert(await drawnStill(), 'with reduced motion every icon is drawn');
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  // On hover: still until pointed at; once: drawn in, its act, and it stays.
  await go(s, '/#/animated-icon');
  await until(() => page.$('.demo-play .demo-frame.is-light .fui-animated-icon'), 'the playground');
  await clickText(page, '.demo-play__control [role=radio]', 'On hover');
  const inButton = () => page.$('.demo-play .demo-frame.is-light .fui-button .fui-animated-icon');
  await until(async () => (await (await inButton())?.evaluate((e) => e.classList.contains('fui-animated-icon--hover'))), 'the icon on hover');
  eq(await (await inButton()).evaluate((e) => e.getAnimations({ subtree: true }).length), 0, 'on hover: still before');
  await (await page.$('.demo-play .demo-frame.is-light .fui-button')).hover();
  await until(async () => (await (await inButton()).evaluate((e) => e.getAnimations({ subtree: true }).some((a) => a.playState === 'running'))), 'on hover: it moves while pointed at');
  // Once, not for ever: still pointed at, it does its act, stops drawn and stays so; pointed at again, it plays again.
  const doneAndDrawn = () => page.evaluate(() => {
    const svg = document.querySelector('.demo-play .demo-frame.is-light .fui-button .fui-animated-icon');
    const anims = svg.getAnimations({ subtree: true });
    return anims.length > 0 && anims.every((a) => a.playState === 'finished') && [...svg.children].every((el) => Math.abs(parseFloat(getComputedStyle(el).strokeDashoffset)) < 1e-3 && parseFloat(getComputedStyle(el).opacity) > .99);
  });
  await until(doneAndDrawn, 'on hover: it plays once and stops drawn, still pointed at', 6000);
  await page.mouse.move(0, 0);
  await (await page.$('.demo-play .demo-frame.is-light .fui-button')).hover();
  await until(async () => (await (await inButton()).evaluate((e) => e.getAnimations({ subtree: true }).some((a) => a.playState === 'running'))), 'on hover: pointed at again, it plays again');
  await page.mouse.move(0, 0);
  await clickText(page, '.demo-play__control [role=radio]', 'Once');
  await until(async () => (await (await inButton())?.evaluate((e) => e.classList.contains('fui-animated-icon--once'))), 'the icon once');
  await until(() => page.evaluate(() => {
    const svg = document.querySelector('.demo-play .demo-frame.is-light .fui-button .fui-animated-icon');
    const anims = svg.getAnimations({ subtree: true });
    return anims.every((a) => a.playState === 'finished') && [...svg.children].every((el) => Math.abs(parseFloat(getComputedStyle(el).strokeDashoffset)) < 1e-3);
  }), 'once: it ends drawn, and stays', 8000);
  assert(!s.problems.length, s.problems.join('\n'));
});
await check('animated icons everywhere: an icon in anything pressable moves once on hover, a busy one turns until told to stop', async () => {
  await go(s, '/#/foundation');
  await until(() => page.$('.demo-icons'), 'the page');
  // Drawn with FinUI in a page of its site, whose <IconMotion /> looks after every icon that comes: this one's too.
  const { bundle } = await import(path.join(DIR, 'tools/bundle.mjs'));
  const { outputFiles: [{ text: demo }] } = await bundle({ write: false, stdin: { resolveDir: DIR, loader: 'tsx', contents: `
    import { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { Button } from '@/components/ui/button';
    import { ErrorState } from '@/components/ui/error';
    import { Icon } from '@/components/ui/icon';
    const w = window as any;
    function Demo() {
      const [busy, setBusy] = useState(false), [late, setLate] = useState(false), [failed, setFailed] = useState(false);
      Object.assign(w, { awBusy: setBusy, awLate: setLate, awFail: setFailed });
      return (
        <>
          <Button id="aw-btn" busy={busy && 'Refresh'}><Icon name="refresh" size={24} />Refresh</Button>
          <p id="aw-p"><Icon name="heart" size={24} />Words, not a control</p>
          <a href="#/foundation" id="aw-a">{late && <Icon name="download" size={24} />}A link</a>
          {failed && <div id="aw-error"><ErrorState error={new Error('Jellyfin did not answer')} onRetry={() => { w.awAsked = (w.awAsked || 0) + 1; }} /></div>}
        </>
      );
    }
    const box = document.createElement('div');
    box.id = 'aw';
    document.body.prepend(box);
    const root = createRoot(box);
    w.awStop = () => { root.unmount(); box.remove(); };
    root.render(<Demo />);` } });
  const made = await page.evaluate(async (js) => {
    await import(URL.createObjectURL(new Blob([js], { type: 'text/javascript' })));
    await new Promise((r) => setTimeout(r, 50));
    window.awLate(true);   // an icon that arrives later, in a link already there
    await new Promise((r) => setTimeout(r, 100));
    const cls = (sel) => document.querySelector(sel).classList.value;
    return { named: document.querySelector('#aw-btn svg').dataset.icon, btn: cls('#aw-btn svg'), p: cls('#aw-p svg'), a: cls('#aw-a svg') };
  }, demo);
  eq(made.named, 'refresh', 'an icon says which it is');
  assert(/fui-animated-icon--hover/.test(made.btn), `an icon in a button moves on hover: ${made.btn}`);
  assert(/fui-animated-icon--hover/.test(made.a), `an icon put into a link later moves on hover too: ${made.a}`);
  assert(!/fui-animated-icon/.test(made.p), `an icon in words stays the static one: ${made.p}`);
  await page.hover('#aw-btn');
  await until(() => page.$eval('#aw-btn svg', (e) => e.getAnimations({ subtree: true }).some((a) => a.playState === 'running')), 'the button pointed at, its icon moves');
  await until(() => page.$eval('#aw-btn svg', (e) => e.getAnimations({ subtree: true }).every((a) => a.playState === 'finished')), 'and stops: once', 6000);
  await page.mouse.move(0, 0);
  // Busy: refresh turns on and on, past the length of a whole cycle, until it is told to stop, then ends its turn upright.
  const turning = () => page.$eval('#aw-btn svg', (e) => e.getAnimations({ subtree: true }).some((a) => a.playState === 'running' && /spin|busy/.test(a.animationName)));
  await page.evaluate(() => window.awBusy(true));
  await until(turning, 'busy: it turns');
  await new Promise((r) => setTimeout(r, 3600));   // longer than a cycle of 3 s
  assert(await turning(), 'busy: still turning after a whole cycle, not pointed at');
  // Pressed, it is pointed at when the answer comes: it stops, and does not take that for a new hover and spin again.
  await page.hover('#aw-btn');
  await page.evaluate(() => window.awBusy(false));
  await until(async () => !(await page.$eval('#aw-btn svg', (e) => e.classList.contains('is-busy'))), 'told to stop, it stops', 3000);
  const upright = () => page.$eval('#aw-btn svg', (e) => [...e.children].every((p) => { const t = getComputedStyle(p).transform; return t === 'none' || new DOMMatrix(t).isIdentity; })
    && !e.getAnimations({ subtree: true }).some((a) => a.playState === 'running'));
  eq(await upright(), true, 'it stops upright and still, though still pointed at');
  await new Promise((r) => setTimeout(r, 600));
  eq(await upright(), true, 'and stays so while the pointer stays');
  await page.mouse.move(1400, 880);
  await page.hover('#aw-btn');
  await until(() => page.$eval('#aw-btn svg', (e) => e.getAnimations({ subtree: true }).some((a) => a.playState === 'running')), 'pointed at anew, it plays again');
  await page.mouse.move(1400, 880);
  // An error's Try again: its refresh turns from the press until the view is replaced by what it tried again for.
  await page.evaluate(() => window.awFail(true));
  await (await until(() => page.$('#aw-error button'), 'the error')).click();
  await page.mouse.move(1400, 880);
  await new Promise((r) => setTimeout(r, 400));
  const retried = await page.evaluate(() => {
    const svg = document.querySelector('#aw-error button svg');
    return { asked: window.awAsked, busy: svg.classList.contains('is-busy'), turning: svg.getAnimations({ subtree: true }).some((a) => a.playState === 'running') };
  });
  await page.evaluate(() => window.awStop());
  eq(retried, { asked: 1, busy: true, turning: true }, 'Try again: asked once, and its refresh turns');
  assert(!s.problems.length, s.problems.join('\n'));
});
await check('setting row: its control, whatever it is, sits on the middle of the name and help beside it', async () => {
  // A switch hung from the top of the row while a number or a text field looked centred: those are about as tall as
  // the name and its help, so they were centred by chance, and the 22 px switch showed the row aligned to the top.
  await go(s, '/#/setting-row');
  for (const kind of ['A number', 'A switch', 'Words']) {
    await clickText(page, '.demo-play__control [role=radio]', kind);
    await new Promise((r) => setTimeout(r, 150));
    for (const help of [true, false]) {
      await page.evaluate((on) => { const sw = document.querySelector('.demo-play__control[data-control="help"] [role=switch]'); if ((sw.getAttribute('aria-checked') === 'true') !== on) sw.click(); }, help);
      await new Promise((r) => setTimeout(r, 150));
      const off = await page.$eval('.demo-play .demo-frame.is-light .fui-setting-row', (row) => {
        const mid = (e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
        return Math.abs(mid(row.querySelector('.fui-setting-row__control')) - mid(row.firstElementChild));
      });
      assert(off <= 1, `${kind}${help ? ', with help' : ''}: the control is ${off.toFixed(1)} px off the middle of the text beside it`);
    }
  }
  assert(!s.problems.length, s.problems.join('\n'));
});
await check('calendar: moves by month with its buttons and its keys, and picks one day, several or a range', async () => {
  await go(s, '/#/calendar');
  const cal = () => until(() => page.$('.demo-play .demo-frame.is-light .fui-calendar'), 'the calendar');
  const flip = async (label) => { await page.evaluate((l) => [...document.querySelectorAll('.demo-play__control')].find((c) => c.textContent.includes(l)).querySelector('[role=switch]').click(), label); };
  const pick = (label) => clickText(page, '.demo-play__control [role=radio]', label);
  const caption = async () => (await cal()).$eval('.fui-calendar__caption', (c) => c.textContent.trim());
  const day = async (key) => (await cal()).$(`.fui-calendar__day[data-day="${key}"]`);
  const chosen = async () => (await cal()).$$eval('[aria-selected="true"] .fui-calendar__day', (bs) => bs.map((b) => b.dataset.day));
  const nav = async (which) => (await (await cal()).$(`.fui-calendar__nav[aria-label="${which} month"]`)).click();
  // As it opens: one day. The buttons change the month, a click picks, the keys move and Enter picks.
  eq(await caption(), 'October 2026', 'the month it opens on');
  await nav('Next'); eq(await caption(), 'November 2026', 'next month');
  await nav('Previous'); await nav('Previous'); eq(await caption(), 'September 2026', 'two back');
  await nav('Next');
  await (await day('2026-10-14')).click();
  eq(await chosen(), ['2026-10-14'], 'a click picks the day, and only it');
  eq(await (await cal()).$$eval('.fui-calendar__day[tabindex="0"]', (bs) => bs.map((b) => b.dataset.day)), ['2026-10-14'], 'one day in the tab order: the picked one');
  await (await day('2026-10-14')).focus();
  for (const k of ['ArrowRight', 'ArrowDown']) await page.keyboard.press(k);
  eq(await page.evaluate(() => document.activeElement.dataset.day), '2026-10-22', 'the arrows move the focus by a day and a week');
  await page.keyboard.press('PageDown');
  eq(await caption(), 'November 2026', 'Page Down turns the month, the focus with it');
  eq(await page.evaluate(() => document.activeElement.dataset.day), '2026-11-22', 'the same day of the next month');
  await page.keyboard.press('Enter');
  eq(await chosen(), ['2026-11-22'], 'Enter picks the focused day');
  // Several days, switched on: each click adds or takes away.
  await pick('Several days');
  for (const k of ['2026-10-02', '2026-10-09', '2026-10-16']) await (await day(k)).click();
  eq(await chosen(), ['2026-10-02', '2026-10-09', '2026-10-16'], 'three picked');
  await (await day('2026-10-09')).click();
  eq(await chosen(), ['2026-10-02', '2026-10-16'], 'a second click takes one away');
  // A range, switched on, switches several days off: two clicks, the days between marked.
  await pick('A range');
  await (await day('2026-10-12')).click();
  await (await day('2026-10-18')).click();
  eq(await chosen(), ['2026-10-12', '2026-10-18'], 'its two ends');
  eq(await (await cal()).$$eval('.is-in-range .fui-calendar__day', (bs) => bs.map((b) => b.dataset.day)), ['2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17'], 'the days between');
  // Within limits: a day outside them cannot be picked, nor the month before reached.
  await flip('Within limits');
  assert(await (await cal()).$eval('.fui-calendar__day[data-day="2026-10-01"]', (b) => b.disabled), 'a day before min is off');
  assert(await (await cal()).$eval('.fui-calendar__nav[aria-label="Previous month"]', (b) => b.disabled), 'no month before min');
  // Marks say what is on a day, to a screen reader too; a week can start on Sunday.
  assert(/Sintel/.test(await (await cal()).$eval('.fui-calendar__day[data-day="2026-10-09"]', (b) => b.getAttribute('aria-label'))), 'a marked day names its mark');
  await flip('Week starts on Sunday');
  eq(await (await cal()).$eval('.fui-calendar__grid thead th', (t) => t.textContent.trim()), 'Su', 'Sunday first');
  assert(!s.problems.length, s.problems.join('\n'));
});
// A choice is a row of radios, or a list to open when it has more than the panel holds.
const choose = async (control, label) => page.evaluate((c, l) => {
  const box = document.querySelector(`.demo-play__control[data-control="${c}"]`);
  const radio = [...box.querySelectorAll('[role=radio], [role=switch]')].find((r) => r.textContent.trim() === l || box.textContent.trim() === l);
  if (radio) return radio.click();
  const select = box.querySelector('select');
  select.value = [...select.options].find((o) => o.textContent.trim() === l).value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}, control, label);
await check('button: every variant is a named control with a visible focus ring, and the primary differs by theme', async () => {
  await go(s, '/#/button'); await page.waitForSelector('.demo-play .demo-frame .fui-button', { timeout: 8000 });
  for (const [label, cls] of [['Primary', '--primary'], ['Ghost', '--ghost'], ['Danger', '--danger'], ['Icon', '--icon']]) {
    await choose('variant', label);
    await until(() => page.$(`.demo-play .demo-frame .fui-button${cls}`), `the variant ${label}`);
    const shown = await page.$$eval('.demo-play .demo-frame .fui-button', (bs) => bs.map((b) => (b.getAttribute('aria-label') || b.textContent).trim()));
    assert(shown.every(Boolean), `${label}: a button without a name`);
  }
  await choose('size', 'Small');
  await until(() => page.$('.demo-play .demo-frame .fui-button--sm'), 'the small size');
  await choose('variant', 'Primary');
  await page.focus('.demo-play .demo-frame.is-light .fui-button');
  await page.keyboard.press('Tab'); await page.keyboard.down('Shift'); await page.keyboard.press('Tab'); await page.keyboard.up('Shift');
  const ring = await page.evaluate(() => { const st = getComputedStyle(document.activeElement); return [document.activeElement.className, st.outlineStyle, st.outlineWidth]; });
  assert(/fui-button/.test(ring[0]) && ring[1] === 'solid' && ring[2] === '2px', `the focused button shows no ring: ${ring.join(' ')}`);
  await clickText(page, '[role=radio]', 'Both themes');
  await until(() => page.$$('.demo-play .demo-frame .fui-button--primary').then((b) => b.length === 2), 'the primary in both themes');
  const looks = await page.$$eval('.demo-play .demo-frame .fui-button--primary', (bs) => [...new Set(bs.map((b) => getComputedStyle(b).backgroundColor))]);
  assert(looks.length === 2, `a primary button looks the same in both themes: ${looks.join(', ')}`);
  await clickText(page, '[role=radio]', 'Page theme');
});
await check('rank list: a row with nothing under its name centres the name on the row, like its picture', async () => {
  await go(s, '/#/rank-list'); await page.waitForSelector('.fui-rank-list__row', { timeout: 8000 });
  for (const pictures of [false, true]) {
    await page.evaluate(() => { const sw = document.querySelector('.demo-play__control[data-control="sub"] [role=switch]'); if (sw.getAttribute('aria-checked') === 'true') sw.click(); });
    await page.evaluate((on) => { const sw = document.querySelector('.demo-play__control[data-control="thumb"] [role=switch]'); if ((sw.getAttribute('aria-checked') === 'true') !== on) sw.click(); }, pictures);
    await until(() => page.$$eval('.demo-play .fui-rank-list__row', (rows) => rows.length && rows.every((r) => !r.querySelector('.fui-rank-list__sub')?.textContent.trim())), 'rows with nothing under the name');
    const off = await page.$$eval('.demo-play .fui-rank-list__row', (rows) => rows.filter((r) => r.getClientRects().length).map((r) => {
      const a = (r.querySelector('.fui-avatar, .fui-poster') || r.querySelector('.fui-rank-list__rank')).getBoundingClientRect(), n = r.querySelector('.fui-rank-list__name').getBoundingClientRect();
      return Math.abs((n.top + n.bottom) / 2 - (a.top + a.bottom) / 2);
    }));
    assert(off.length, 'no row to look at');
    assert(off.every((d) => d <= 2), `${pictures ? 'with' : 'without'} pictures, names off centre by ${off.map((d) => d.toFixed(1)).join(', ')} px`);
  }
});

section('FinUI create');
const at = (k) => presets.axes.findIndex((a) => a.key === k);
const opt = (k, o) => presets.axes[at(k)].options.findIndex((x) => x.key === o);
const codeOf = (picks) => presets.axes.map((a) => (picks[a.key] || 0).toString(36)).join('');
const frame = async () => (await until(() => page.$('iframe.create-frame'), 'the preview')).contentFrame();
const inPreview = async (fn, arg) => (await frame()).evaluate(fn, arg);
// ---- the inputs and the overlays, used as somebody would: keys, typing, pasting, opening and closing
const inFrame = (sel) => page.$(`.demo-play .demo-frame.is-light ${sel}`);
await check('the inputs work: a slider’s keys, a stepper’s arrows and ends, tags from Enter and back with Backspace, a pasted code, a typed day', async () => {
  await go(s, '/#/slider');
  const thumb = await until(() => inFrame('.fui-slider__thumb'), 'the slider');
  await thumb.focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  eq(await thumb.evaluate((t) => t.getAttribute('aria-valuenow')), '4', 'two steps right from 2');
  await page.keyboard.press('End'); eq(await thumb.evaluate((t) => t.getAttribute('aria-valuetext')), '30 min', 'End: the top, said in words');
  await go(s, '/#/number-stepper');
  const field = await until(() => inFrame('.fui-number-stepper__input'), 'the stepper');
  await field.focus(); await page.keyboard.press('ArrowUp');
  eq(await field.evaluate((i) => i.value), '6', 'Arrow Up steps it');
  await field.click({ clickCount: 3 }); await page.keyboard.type('99'); await page.keyboard.press('Enter');
  await until(async () => (await field.evaluate((i) => i.value)) === '10', 'a number past the end is held at the end');
  assert(await inFrame('.fui-number-stepper__button[aria-label^="More"][disabled]'), 'More is unavailable at the end');
  await go(s, '/#/tag-input');
  const tags = await until(() => inFrame('.fui-tag-input__field'), 'the tag input');
  await tags.type('Comedy'); await page.keyboard.press('Enter'); await tags.type('drama'); await page.keyboard.press('Enter');
  eq(await page.$$eval('.demo-play .demo-frame.is-light .fui-chip--removable', (c) => c.map((x) => x.textContent.trim())), ['Drama', 'Animation', 'Comedy'], 'Enter makes a tag, and a tag already there is not made twice');
  await page.keyboard.press('Backspace');
  eq(await page.$$eval('.demo-play .demo-frame.is-light .fui-chip--removable', (c) => c.length), 2, 'Backspace in the empty field takes the last back');
  await go(s, '/#/otp');
  const first = await until(() => inFrame('.fui-otp__box'), 'the code');
  await first.focus();
  await page.evaluate(() => { const box = document.querySelector('.demo-play .demo-frame.is-light .fui-otp__box'); const e = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true }); e.clipboardData.setData('text', '12 34 56'); box.dispatchEvent(e); });
  eq(await page.$$eval('.demo-play .demo-frame.is-light .fui-otp__box', (b) => b.map((x) => x.value).join('')), '123456', 'a pasted code fills every box');
  assert(await inFrame('.fui-otp.is-complete'), 'and the code is complete');
  await go(s, '/#/date-picker');
  const day = await until(() => inFrame('.fui-date-picker__input'), 'the date picker');
  const retype = async (text) => { await day.focus(); await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await page.keyboard.type(text); await page.keyboard.press('Tab'); };
  await retype('24.12.2026');
  await until(async () => /Thursday,? 24 December 2026/.test(await (await inFrame('.fui-field__help')).evaluate((e) => e.textContent)), 'a typed day said in full');
  await retype('31.02.2026');
  await until(() => inFrame('.fui-field__error'), 'no 31 February: an error in words');
  assert(!s.problems.length, s.problems.join('\n'));
});
await check('the overlays work: a dropdown opens its menu on Arrow Down and Esc gives the focus back; a popover, a drawer and a toast open and go', async () => {
  await go(s, '/#/dropdown-menu');
  const dd = await until(() => inFrame('.fui-dropdown-menu'), 'the dropdown');
  await dd.focus(); await page.keyboard.press('ArrowDown');
  await until(() => page.$('.fui-context-menu'), 'its menu');
  eq(await dd.evaluate((b) => b.getAttribute('aria-expanded')), 'true', 'it says it is open');
  eq(await page.evaluate(() => document.activeElement.textContent.trim()), 'Rename', 'the first item has the focus');
  await page.keyboard.press('Escape');
  await until(async () => (await dd.evaluate((b) => b.getAttribute('aria-expanded'))) === 'false' && (await page.evaluate(() => document.activeElement.classList.contains('fui-dropdown-menu'))), 'Esc closes it and gives the focus back');
  await go(s, '/#/popover');
  const pb = await until(() => inFrame('.fui-popover__demo > .fui-button'), 'the popover’s button');
  await pb.click();
  await until(() => page.$('body > .fui-popover:not([hidden])'), 'the popover beside it');
  await page.keyboard.press('Escape');
  await until(async () => !(await page.$('body > .fui-popover')) && (await pb.evaluate((b) => b === document.activeElement)), 'Esc closes it and gives the focus back');
  await go(s, '/#/drawer');
  await (await until(() => inFrame('.fui-drawer__demo > .fui-button'), 'the drawer’s button')).click();
  await until(() => page.$('.fui-modal__overlay .fui-drawer'), 'the drawer, over the page');
  await page.keyboard.press('Escape');
  await until(async () => !(await page.$('.fui-modal__overlay:not(.is-closing) .fui-drawer')), 'Esc closes it');
  await go(s, '/#/toast');
  await (await until(() => inFrame('.fui-toast__demo > .fui-button'), 'the toast’s button')).click();
  const live = await until(() => page.$('.fui-toast__region .fui-toast'), 'a toast at the edge of the window');
  await (await live.$('.fui-toast__close')).click();
  await until(async () => !(await page.$('.fui-toast__region .fui-toast')), 'Dismiss takes it away');
  assert(!s.problems.length, s.problems.join('\n'));
});
await check('navigation works: tabs move with the arrows and show their panel, a shortened trail shows every place, a shelf glides on its arrow, a step done can be gone back to', async () => {
  await go(s, '/#/tabs');
  const tab = await until(() => inFrame('.fui-tabs__tab[aria-selected="true"]'), 'the tabs');
  await tab.focus(); await page.keyboard.press('ArrowRight');
  eq(await page.evaluate(() => document.activeElement.textContent.replace(/\d+/g, '').trim()), 'Plays', 'the arrow moves to the next tab');
  eq(await (await inFrame('.fui-tabs__panel')).evaluate((p) => p.textContent), '31 plays by 5 people.', 'and shows its panel');
  await page.keyboard.press('End');
  eq(await page.evaluate(() => document.activeElement.textContent.replace(/\d+/g, '').trim()), 'Cast & crew', 'End: the last');
  await go(s, '/#/breadcrumb');
  const more = await until(() => inFrame('.fui-breadcrumb__more'), 'the ellipsis');
  eq(await page.$$eval('.demo-play .demo-frame.is-light .fui-breadcrumb__item', (l) => l.length), 4, 'shortened to four places');
  await more.click();
  eq(await page.$$eval('.demo-play .demo-frame.is-light .fui-breadcrumb__item', (l) => l.length), 6, 'every place, once asked');
  await go(s, '/#/shelf');
  const row = await until(() => inFrame('.fui-shelf__row'), 'the shelf');
  await until(async () => (await (await inFrame('.fui-shelf__arrow')).evaluate((b) => b.getAttribute('aria-disabled'))) === 'true', 'back unavailable at the start');
  await (await page.$$('.demo-play .demo-frame.is-light .fui-shelf__arrow'))[1].click();
  await until(async () => (await row.evaluate((r) => r.scrollLeft)) > 100, 'the arrow glides it on');
  await go(s, '/#/steps');
  assert(await until(() => inFrame('.fui-steps__step.is-done button.fui-steps__go'), 'a step done'), 'a step done is a button');
  assert(!(await inFrame('.fui-steps__step.is-later:not(:nth-child(3)) button')), 'a step two ahead is not');
  assert(!s.problems.length, s.problems.join('\n'));
});
await check('charts are read with the keys and by screen readers: one tab stop, the arrows move a tooltip from mark to mark, every number in a table', async () => {
  for (const [name, first] of [['bar-chart', 'Sun'], ['line-chart', 'Oct'], ['donut-chart', 'Other'], ['heatmap', 'Sun 23']]) {
    await go(s, `/#/${name}`);
    const target = await until(() => inFrame('.fui-chart__target'), `${name}: the plot`);
    eq(await page.$$eval('.demo-play .demo-frame.is-light [tabindex="0"]', (t) => t.filter((x) => x.closest('.fui-chart')).length), 1, `${name}: one tab stop`);
    assert(await target.evaluate((t) => t.getAttribute('role') === 'img' && t.getAttribute('aria-label').length > 10), `${name}: named in words`);
    await target.focus();
    const tip = () => page.$eval('.fui-tooltip:not([hidden]) .fui-tooltip__title', (e) => e.textContent).catch(() => null);
    eq(await until(tip, `${name}: a tooltip on focus`), first, `${name}: focus starts at the last mark`);
    await page.keyboard.press('Home');
    await until(async () => (await tip()) !== first, `${name}: Home moves it`);
    await page.keyboard.press('Tab');
    await until(async () => !(await page.$('.fui-tooltip:not([hidden])')), `${name}: leaving hides it`);
    assert(await inFrame('table.sr-only td'), `${name}: the numbers in a table`);
  }
  assert(!s.problems.length, s.problems.join('\n'));
});
const presetIn = () => inPreview(() => document.querySelector('style[data-preset]')?.textContent || '');
// ---- blocks: one per family, each used several ways by its switches, its code following them
const FAMILY = ['calendar', 'chart', 'form', 'list', 'state', 'look', 'page', 'watching', 'dashboard', 'account', 'library', 'phone'];
const blk = () => page.$('.demo-play .demo-frame.is-light');
const sw = (label, on = true) => page.evaluate(({ l, on }) => {
  const c = [...document.querySelectorAll('.demo-play__control')].find((x) => x.textContent.trim() === l);
  const t = c.querySelector('[role=switch]');
  if ((t.getAttribute('aria-checked') === 'true') !== on) t.click();
}, { l: label, on });
// A choice is a row of radios, or a select when it has more than a phone's width holds.
const kind = (label) => page.evaluate((l) => {
  const radio = [...document.querySelectorAll('.demo-play__control [role=radio]')].find((r) => r.textContent.trim() === l);
  if (radio) return radio.click();
  const select = [...document.querySelectorAll('.demo-play__control select')].find((x) => [...x.options].some((o) => o.textContent.trim() === l));
  select.value = [...select.options].find((o) => o.textContent.trim() === l).value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}, label);
const openBlock = async (key) => { await go(s, `/#/block-${key}`); await until(() => page.$('.demo-play .demo-frame.is-light'), `${key}'s block`); };
const pressIn = async (el, words) => (await el.evaluateHandle((e, w) => [...e.querySelectorAll('button')].find((x) => x.textContent.trim() === w || x.getAttribute('aria-label') === w), words)).click();

await check('blocks: one per family in the gallery’s list, each with its switches, its code, and every way of it in FinUI create', async () => {
  await go(s, '/');
  // The list itself, as the page has it: blocks.js builds elements, so it is read in the browser.
  const BLOCKS = (await (await import(path.join(DIR, 'tools/bundle.mjs'))).load('blocks/index.ts')).BLOCKS.map(({ key, name, preview, controls }) => ({ key, name, group: 'Blocks', previews: preview.length, controls: controls.length }));
  eq(BLOCKS.map((b) => b.key), FAMILY, 'one block for each family, not one for every way of using it');
  for (const b of BLOCKS) assert(b.group === 'Blocks' && b.controls >= 3 && b.previews >= 3, `${b.key}: a block with switches and several ways to show it (${JSON.stringify(b)})`);
  await openBlock(BLOCKS[0].key);
  const nav = await page.$$eval('.fui-sections__link', (as) => as.map((a) => [a.getAttribute('href'), a.textContent.trim(), a.closest('.fui-sections__group')?.querySelector('.fui-sections__group-title')?.textContent.trim()]));
  for (const b of BLOCKS) {
    const entry = nav.find(([href]) => href === `#/block-${b.key}`);
    assert(entry && entry[1] === b.name && entry[2] === 'Blocks', `${b.key}: its entry in the list, named, under Blocks`);
    await openBlock(b.key);
    await clickText(page, '[role=radio]', 'Both themes');
    await until(async () => (await page.$$eval('.demo-play .demo-frame', (fs) => fs.length)) === 2, `${b.key}: both themes`);
    await clickText(page, '[role=radio]', 'Page theme');
    assert(await page.$('.demo-block__head .fui-copy__button'), `${b.key}: its HTML to copy`);
    await until(() => page.$('.demo-code [data-lang="tsx"]'), `${b.key}: its code`);
    eq(await page.$eval('.fui-sections__link.is-active', (a) => a.getAttribute('href')), `#/block-${b.key}`, `${b.key}: marked in the list`);
  }
  await page.setViewport({ width: 390, height: 800 });
  for (const b of BLOCKS) {
    await openBlock(b.key);
    eq(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${b.key}: nothing sticks out at 390 px`);
  }
  await page.setViewport({ width: 1440, height: 900 });
  // FinUI create draws every block in every way it is shown.
  await go(s, '/create/');
  const ways = BLOCKS.reduce((n, b) => n + b.previews, 0);
  await until(async () => (await inPreview(() => document.querySelectorAll('.pv-masonry > *, .pv > :not(.fui-page-header):not(.fui-stat-tile__grid):not(.pv-masonry)').length)) === ways, `${ways} cards in the preview`);
  assert(!s.problems.length, s.problems.join('\n'));
});

await check('blocks work: every switch puts in what it says, and what they offer to press, type, pick or drop does it', async () => {
  const words = async () => (await blk()).evaluate((e) => e.textContent);
  // Calendar: a range, several days, what comes out, times, the week; the code with only what is on.
  await openBlock('calendar');
  eq(await page.$$eval('.demo-play__control', (cs) => cs.map((c) => c.textContent.trim())), ['Several days', 'A range', 'What comes out', 'Times', 'The week’s plans', 'Say it in words', 'Week starts on Sunday'], 'calendar: its switches');
  let b = await blk();
  const cap = await b.$eval('.fui-calendar__caption', (c) => c.textContent);
  await (await b.$('.fui-calendar__nav[aria-label="Next month"]')).click();
  assert((await (await blk()).$eval('.fui-calendar__caption', (c) => c.textContent)) !== cap, 'calendar: the next month');
  await sw('A range'); b = await blk();
  for (const d of ['2026-10-05', '2026-10-09']) await (await b.$(`.fui-calendar__day[data-day="${d}"]`)).click();
  eq(await b.$$eval('.is-in-range', (c) => c.length), 3, 'a range: the days between two clicks');
  assert(/5 – 9 October · 5 days/.test(await words()), 'a range: said in words');
  await sw('Several days'); b = await blk();
  for (const d of ['2026-10-03', '2026-10-10', '2026-10-17']) await (await b.$(`.fui-calendar__day[data-day="${d}"]`)).click();
  assert(/3 days: 3, 10, 17 October/.test(await words()), 'several days: in words');
  await sw('Several days', false); await sw('What comes out'); b = await blk();
  await (await b.$('.fui-calendar__day[data-day="2026-10-14"]')).click();
  assert(/Tears of Steel/.test(await words()), 'what comes out: on the picked day');
  await sw('Times'); b = await blk();
  await (await b.evaluateHandle((e) => [...e.querySelectorAll('.blk-slots button')].find((x) => x.textContent === '21:00'))).click();
  assert(/Starts at 21:00/.test(await words()), 'times: the chosen time said');
  await sw('The week’s plans'); b = await blk();
  await (await b.$('.fui-calendar__day[data-day="2026-10-07"]')).click();
  assert(/Mon 5/.test(await b.$eval('.blk-agenda', (e) => e.textContent)), 'the week’s plans: the week of the picked day');
  await sw('Say it in words', false);
  // Chart: every kind draws, and its switches add a legend, numbers, a summary and an export.
  await openBlock('chart');
  for (const [k, sel] of [['Bars', '.blk-chart rect'], ['Line', '.blk-chart path'], ['Area', '.blk-chart path'], ['Donut', '.blk-donut circle'], ['Rings', '.blk-donut circle'], ['Radar', '.blk-radar polygon'], ['Heatmap', '.blk-heat__cell'], ['Bar list', '.blk-bars__row'], ['Storage', '.blk-stackbar span']]) {
    await kind(k);
    await until(async () => (await blk()).$(sel), `chart: ${k} drawn`);
  }
  await kind('Bars');
  await sw('Legend', false); await until(async () => !(await (await blk()).$('.blk-legend')), 'chart: no legend');
  await sw('Numbers above'); await until(async () => (await blk()).$('.fui-stat-tile'), 'chart: numbers above');
  await sw('A summary line'); await until(async () => /more than the month before/.test(await words()), 'chart: a summary');
  await sw('An export button'); await until(async () => (await blk()).evaluate((e) => [...e.querySelectorAll('button')].some((x) => x.textContent.includes('Export'))), 'chart: an export');
  // Form: a sign-in to start; a password that shows and hides; a code; people; a file; a service.
  await openBlock('form');
  b = await blk();
  assert(/Sign in/.test(await b.$eval('.fui-button--primary', (x) => x.textContent)), 'form: a sign-in as it opens');
  await pressIn(b, 'Show the password');
  eq(await (await blk()).$eval('#blk-pass', (i) => i.type), 'text', 'form: the password shown');
  await pressIn(await blk(), 'Hide the password');
  eq(await (await blk()).$eval('#blk-pass', (i) => i.type), 'password', 'form: and hidden again');
  await sw('Two-step code'); b = await blk();
  assert(/Verify/.test(await b.$eval('.fui-button--primary', (x) => x.textContent)), 'form: a code says Verify');
  await (await b.$('.fui-otp__box')).click();
  await page.keyboard.type('391752');
  eq(await b.$$eval('.fui-otp__box', (bs) => bs.map((x) => x.value).join('')), '391752', 'form: six digits, one a box');
  await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace');
  eq(await b.$$eval('.fui-otp__box', (bs) => bs.map((x) => x.value).join('')), '3917', 'form: Backspace steps back');
  await sw('Two-step code', false); await sw('People to invite'); b = await blk();
  await pressIn(b, 'Another');
  assert(/3 people invited/.test(await words()), 'form: another person, counted');
  await sw('People to invite', false); await sw('A file to import'); b = await blk();
  const file = path.join(os.tmpdir(), 'jellystat-backup-qa.json'); fs.writeFileSync(file, '{"plays":[]}');
  await (await b.$('input[type=file]')).uploadFile(file);
  await until(() => words().then((t) => t.includes('jellystat-backup-qa.json')), 'form: the chosen file named');
  await sw('A file to import', false); await sw('A service to connect'); b = await blk();
  await pressIn(b, 'Show the key');
  eq(await (await blk()).$eval('#blk-svc-key', (i) => i.type), 'text', 'form: the service key shown');
  // List: one set of rows, each switch a feature of every row; filters filter, unread marks are read.
  await openBlock('list');
  await sw('Numbered'); await until(async () => (await (await blk()).$$('.blk-rank')).length === 4, 'list: numbered');
  await sw('Roles'); await until(async () => (await (await blk()).$$('select')).length >= 3, 'list: a role to choose');
  await sw('Unread marks'); b = await blk();
  await pressIn(b, 'Mark all as read');
  eq(await (await blk()).$$eval('.is-unread', (r) => r.length), 0, 'list: all read');
  await sw('Filters'); b = await blk();
  await (await b.$('input[type=search]')).type('sin');
  await until(async () => (await (await blk()).$$eval('.blk-list__row:not([hidden])', (r) => r.map((x) => x.textContent))).length === 1, 'list: typing narrows the rows');
  const chips = await (await blk()).$$eval('.fui-chip--removable', (c) => c.length);
  await (await (await blk()).$('.fui-chip--removable button')).click();
  eq(await (await blk()).$$eval('.fui-chip--removable', (c) => c.length), chips - 1, 'list: a filter taken off');
  // State: a question answered and undone; a banner dismissed; a dialog.
  await openBlock('state');
  await kind('A question'); b = await blk();
  await pressIn(b, 'Remove');
  assert(/Removed/.test(await words()), 'state: the answer taken');
  await pressIn(await blk(), 'Undo');
  assert(/Keep it/.test(await words()), 'state: and undone');
  await kind('Error'); await sw('As a banner'); await sw('Dismissible');
  await until(async () => (await blk()).$('.blk-callout'), 'state: a banner');
  await (await (await blk()).$('.blk-callout button[aria-label^="Dismiss"]')).click();
  eq(await (await blk()).$$eval('.blk-callout', (c) => c.length), 0, 'state: dismissed');
  await sw('In a dialog'); await until(async () => (await blk()).$('.fui-modal'), 'state: in a dialog');
  // Look: its parts, and the pages of its pagination turn.
  await openBlock('look');
  await sw('Buttons'); b = await blk();
  const at = await b.$eval('.fui-pagination__info', (e) => e.textContent);
  await (await b.$('button[aria-label="Next page"]')).click();
  assert((await (await blk()).$eval('.fui-pagination__info', (e) => e.textContent)) !== at, 'look: the next page');
  for (const [label, sel] of [['Keyboard keys', '.blk-kbd'], ['Facts', '.fui-facts, dl'], ['Focus and icons', '.blk-focused'], ['Badges and chips', '.fui-badge, .fui-chip']]) { await sw(label); await until(async () => (await blk()).$(sel), `look: ${label}`); }
  // Page: settings whose menu moves, and an app sidebar whose page moves.
  await openBlock('page');
  await kind('Settings'); b = await blk();
  await (await b.$('.fui-sections__link[href$="/notifications"]')).click();
  eq(await (await blk()).$eval('.fui-sections__link.is-active', (a) => a.textContent.trim()), 'Notifications', 'page: the settings menu moves');
  await sw('App sidebar'); b = await blk();
  await (await b.evaluateHandle((e) => [...e.querySelectorAll('.blk-side__item')].find((x) => x.textContent.includes('Security')))).click();
  eq(await (await blk()).$eval('.blk-side__item.is-active', (a) => a.textContent.trim()), 'Security', 'page: the sidebar moves');
  await kind('Not found'); await until(async () => (await blk()).$('.blk-404'), 'page: not found');
  assert(!s.problems.length, s.problems.join('\n'));
});

// What somebody has who follows the note beside the code: React, FinUI's components and lib where the installer puts them
// (`@/components/ui`, `@/lib`), and nothing else of FinUI's.
const PROJECT = fs.mkdtempSync(path.join(os.tmpdir(), 'finui-project-'));
for (const f of [...registry.foundation, ...registry.components.flatMap((c) => c.files)]) { fs.mkdirSync(path.dirname(path.join(PROJECT, f)), { recursive: true }); fs.copyFileSync(path.join(DIR, f), path.join(PROJECT, f)); }
fs.writeFileSync(path.join(PROJECT, 'tsconfig.json'), JSON.stringify({ compilerOptions: { jsx: 'react-jsx', paths: { '@/*': ['./*'] } } }));
const { build: bundled } = createRequire(path.join(DIR, 'package.json'))('esbuild');
/** The block's file saved in that project, drawn by React itself (not Preact, which the site runs on) with these props. */
async function pasted(name, tsx, props) {
  fs.writeFileSync(path.join(PROJECT, 'block.tsx'), tsx);
  const contents = `import { flushSync } from 'react-dom'; import { createRoot } from 'react-dom/client'; import { ${name} } from './block';
    flushSync(() => createRoot(document.querySelector('main')).render(<${name} {...${JSON.stringify(props)}} />));`;
  const { outputFiles: [{ text }] } = await bundled({ stdin: { contents, resolveDir: PROJECT, loader: 'tsx' }, bundle: true, write: false, format: 'esm', jsx: 'automatic', logLevel: 'silent', nodePaths: [path.join(DIR, 'node_modules')], define: { 'process.env.NODE_ENV': '"development"' } });
  return text;
}
await check('a block’s code, as the gallery shows it, works pasted into a page that has nothing but FinUI', async () => {
  const { BLOCKS } = await (await import(path.join(DIR, 'tools/bundle.mjs'))).load('blocks/index.ts');
  for (const [key, on, choice] of [['calendar', [], null], ['calendar', ['A range', 'What comes out', 'Times', 'The week’s plans', 'Say it in words'], null], ['chart', ['Numbers above', 'A summary line'], 'Radar'],
    ['form', ['Two-step code', 'People to invite', 'A file to import'], null], ['list', ['Filters', 'Unread marks', 'Numbered', 'A timeline'], null], ['state', ['As a banner', 'Dismissible'], 'Error'],
    ['look', ['Buttons', 'Facts', 'Keyboard keys'], null], ['page', ['App sidebar', 'Numbers above'], 'Settings'],
    ['watching', ['Episodes', 'Up next'], null], ['dashboard', ['When people watch', 'Downloads', 'Activity'], null],
    ['account', ['Setup', 'Notifications', 'Two-step code'], null], ['library', ['Search results', 'A person', 'An import'], null]]) {
    await openBlock(key);
    if (choice) await kind(choice);
    for (const label of on) await sw(label);
    const panel = await until(() => page.$('.demo-code'), `${key}: its code`);
    eq(await panel.$$eval('[role=radio]', (rs) => rs.map((r) => r.textContent.trim())), ['React', 'CSS', 'HTML'], `${key}: three ways to take it`);
    assert(await panel.$('.fui-copy__button'), `${key}: a way to copy the code`);
    await new Promise((r) => setTimeout(r, 200));   // the panel follows the last switch
    const [tsx, css, html] = await Promise.all(['tsx', 'css', 'html'].map((l) => panel.$eval(`[data-lang="${l}"]`, (e) => e.textContent)));
    assert(/^import .* from '@\/components\/ui\//m.test(tsx), `${key}: imports FinUI from where the installer puts it`);
    assert(/fui-/.test(html), `${key}: its HTML`);
    // The switches are props of the block, so the one pasted is given what the one on the page was.
    const { controls } = BLOCKS.find((b) => b.key === key), props = Object.fromEntries(controls.map((c) => [c.key, c.choices ? c.choices[0][0] : !!c.on]));
    for (const c of controls) { if (on.includes(c.label)) props[c.key] = true; const own = choice && c.choices?.find(([, label]) => label === choice); if (own) props[c.key] = own[0]; }
    const name = `${key[0].toUpperCase()}${key.slice(1)}Block`, js = await pasted(name, tsx, props);
    // A page of one's own: FinUI's one stylesheet, the block's CSS, and its code as it was copied.
    const own = await browser.newPage();
    const errors = [];
    own.on('pageerror', (e) => errors.push(String(e)));
    await own.goto(`${SITE}/fonts/LICENSE-Inter.txt`);   // any page of the site will do: the code is the same origin as FinUI
    const drawn = await own.evaluate(async ({ js, css, site }) => {
      document.documentElement.innerHTML = `<head><link rel="stylesheet" href="${site}/finui.css"></head><body><main></main></body>`;
      document.head.append(Object.assign(document.createElement('style'), { textContent: css }));
      await new Promise((r) => { const l = document.querySelector('link'); if (l.sheet) r(); else l.onload = r; });
      await import(URL.createObjectURL(new Blob([js], { type: 'text/javascript' })));
      // Styled by the CSS shown: what its elements look like with that CSS, and without it.
      const look = () => [...document.querySelectorAll('main [class*="blk-"]')].map((e) => { const c = getComputedStyle(e); return [c.display, c.gap, c.padding, c.backgroundColor, c.gridTemplateColumns, c.fontSize, c.height].join('|'); });
      const sheet = document.querySelector('style');
      const withIt = look(); sheet.disabled = true; const without = look(); sheet.disabled = false;
      const styled = withIt.filter((v, i) => v !== without[i]).length;
      return { fui: document.querySelectorAll('main [class*="fui-"]').length, blk: document.querySelectorAll('main [class*="blk-"]').length, styled, css: !!css.trim(), text: [...document.querySelector('main').querySelectorAll('svg')].reduce((t, g) => (g.remove(), t), document.querySelector('main')).textContent };
    }, { js, css, site: SITE });
    await own.close();
    assert(!errors.length, `${key} ${on.join(', ')}: ${errors.join('\n')}`);
    assert(drawn.fui, `${key}: drawn with FinUI`);
    // But for the drawings: how many ticks an axis writes is its width's to say.
    if (key !== 'form') eq(drawn.text, await page.$eval('.demo-play .demo-frame', (f) => { const c = f.cloneNode(true); for (const g of c.querySelectorAll('svg')) g.remove(); return c.textContent; }), `${key} ${on.join(', ')}: what it says, pasted and in the gallery`);
    if (drawn.blk) assert(drawn.css && drawn.styled, `${key}: its own classes styled by the CSS shown (${drawn.styled} of ${drawn.blk})`);
  }
  assert(!s.problems.length, s.problems.join('\n'));
});
await check('a picker per axis, a live preview of the preset’s tokens, lock and shuffle, open a preset, and the line that takes it home', async () => {
  await go(s, '/create/');
  await until(() => page.$('.fui-picker__button'), 'the pickers');
  eq(await page.title(), 'Create · FinUI', 'the page names FinUI as it is written');
  // A code only ever grows at its end, so its order is not the one to read in: the axes of one heading stand together under it.
  const headings = [...new Set(presets.axes.map((a) => a.group))], under = headings.flatMap((g) => presets.axes.filter((a) => a.group === g).map((a) => a.key));
  eq(await page.$$eval('.fui-picker__button', (bs) => bs.map((b) => b.dataset.axis)), ['style', ...under], 'the style, then one picker per axis, under the heading it belongs to');
  eq((await page.$eval('.create-side, .create, main', (m) => m.innerText)).split('\n').map((l) => l.trim().toLowerCase()).filter((l) => headings.some((g) => g.toLowerCase() === l)), headings.map((g) => g.toLowerCase()), 'every heading, once');
  await until(() => inPreview(() => !!document.querySelector('.fui-button--primary')), 'a primary button in the preview');
  const pick = async (axis, option) => { await page.click(`.fui-picker__button[data-axis="${axis}"]`); await page.click(`.fui-picker [role=option][data-option="${option}"]`); };
  await pick('accent', 'blue');
  await pick('radius', 'none');
  const code = codeOf({ accent: opt('accent', 'blue'), radius: opt('radius', 'none') });
  await until(async () => (await presetIn()).startsWith(`/* FinUI preset ${code},`), `the preview holds preset ${code}`);
  await until(() => page.url().endsWith(`/create/?preset=${code}`), 'the address carries the code');
  await until(() => inPreview(() => { const b = document.querySelector('.fui-button--primary'); return getComputedStyle(b).borderRadius === '0px' && getComputedStyle(b).backgroundColor === 'rgb(29, 78, 216)'; }), 'a square blue primary button in the light preview');
  eq(await page.$eval('.create-code', (e) => e.textContent.trim()), code, 'the code shown');
  await clickText(page, '.create-top [role=radio]', 'Dark');
  await until(() => inPreview(() => getComputedStyle(document.querySelector('.fui-button--primary')).backgroundColor === 'rgb(59, 130, 246)'), 'the dark side of the blue accent');
  // Moving through a menu previews; Esc puts back what was there.
  await page.click('.fui-picker__button[data-axis="base"]');
  await until(() => page.$('.fui-picker [role=listbox]:not([hidden])'), 'the base colour menu');
  await page.keyboard.press('ArrowDown');
  await until(async () => (await presetIn()).includes('base colour Neutral'), 'the next base colour previewed');
  await page.keyboard.press('Escape');
  await until(async () => !(await page.$('.fui-picker [role=listbox]:not([hidden])')), 'Esc to close the menu');
  await until(async () => (await presetIn()).startsWith(`/* FinUI preset ${code},`), 'the preview put back');
  // Lock the accent, shuffle: everything may move but the accent.
  await page.hover('.fui-picker__button[data-axis="accent"]');
  await page.click('.fui-picker__lock[data-axis="accent"]');
  eq(await page.$eval('.fui-picker__lock[data-axis="accent"]', (b) => b.getAttribute('aria-pressed')), 'true', 'the lock is pressed');
  const before = await page.$eval('.create-code', (e) => e.textContent.trim());
  let moved = false;
  for (let i = 0; i < 6 && !moved; i++) {
    await clickText(page, '.create-panel button', 'Shuffle');
    const now = await page.$eval('.create-code', (e) => e.textContent.trim());
    eq(now[at('accent')], before[at('accent')], 'shuffle kept the locked accent');
    moved = now !== before;
  }
  assert(moved, 'six shuffles changed nothing');
  // The line that takes it home, and the tokens it brings, are this preset's.
  const shown = await page.$eval('.create-code', (e) => e.textContent.trim());
  await clickText(page, '.create-panel button', 'Take it home');
  const install = await until(() => page.$eval('.fui-modal', (m) => m.innerText).catch(() => ''), 'the install dialog');
  // Nothing but curl and sh: no package manager is assumed to be there.
  assert(install.includes(`curl -fsSL https://finui.finstats.no/install.sh | sh -s -- ${shown}`), install);
  assert(!/pnpm|npx|npm /.test(install), `a package manager in the install dialog: ${install}`);
  await clickText(page, '.fui-modal [role=radio]', 'Tokens only');
  const tokensShown = await page.$eval('.fui-modal .create-install__pane:not([hidden])', (p) => p.innerText);
  const fromPage = await presetIn();
  assert(fromPage && tokensShown.includes(fromPage.split('\n')[0]), 'the tokens shown are the preview’s');
  await page.keyboard.press('Escape');
  await until(async () => !(await page.$('.fui-modal')), 'the dialog to close');
  // Open a preset by its code, or by anything with the code in it; a code naming nothing is refused in words.
  const openPreset = async (text) => {
    await clickText(page, '.create-panel button', 'Open preset');
    await page.waitForSelector('.fui-modal input');
    await page.$eval('.fui-modal input', (i) => { i.value = ''; });
    await page.type('.fui-modal input', text);
    await page.keyboard.press('Enter');
  };
  await openPreset('zz');
  await until(() => page.$('.fui-modal .fui-field__error'), 'an error for a code that names nothing');
  await page.keyboard.press('Escape');
  await until(async () => !(await page.$('.fui-modal')), 'the dialog to close');   // or the next one is typed into the one leaving
  await openPreset(`curl -fsSL https://finui.finstats.no/install.sh | sh -s -- ${code} --css`);
  await until(async () => (await page.$eval('.create-code', (e) => e.textContent.trim())) === code, 'the preset opened from a pasted command');
  await go(s, `/create/?preset=${codeOf({ base: opt('base', 'slate') })}`);
  await until(async () => (await page.$eval('.fui-picker__button[data-axis="base"]', (b) => b.textContent)).includes('Slate'), 'the base colour from the address');
  assert(!s.problems.length, s.problems.join('\n'));
});
await check('in Both, the two previews scroll together, linked by default; the switch unlinks and links them again', async () => {
  await go(s, '/create/');
  await until(() => page.$('.fui-picker__button'), 'the page');
  assert(!(await page.$('.create-link:not([hidden])')), 'no link switch shown with one preview');
  await clickText(page, '.create-top [role=radio]', 'Both');
  const frames = async () => Promise.all((await until(async () => { const fs = await page.$$('iframe.create-frame'); return fs.length === 2 && fs; }, 'two previews')).map((f) => f.contentFrame()));
  const [left, right] = await frames();
  await until(() => Promise.all([left, right].map((f) => f.evaluate(() => !!document.querySelector('.fui-card') && document.documentElement.scrollHeight > innerHeight + 300))).then((r) => r.every(Boolean)), 'both previews drawn, taller than their frame');
  const sw = await until(() => page.$('.create-link [role=switch]'), 'the link switch');
  eq(await sw.evaluate((e) => e.getAttribute('aria-checked')), 'true', 'linked by default');
  assert(/link/i.test(await sw.evaluate((e) => e.getAttribute('aria-label') || document.getElementById(e.getAttribute('aria-labelledby'))?.textContent || '')), 'the switch says what it links');
  const at = (f) => f.evaluate(() => Math.round(scrollY));
  // The preview under the pointer is the one being scrolled.
  const over = async (i) => { const box = await (await page.$$('iframe.create-frame'))[i].boundingBox(); await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); };
  await over(0);
  await left.evaluate(() => scrollTo(0, 300));
  await until(async () => (await at(right)) === 300, 'the right preview following the left to 300');
  await over(1);
  await right.evaluate(() => scrollTo(0, 120));
  await until(async () => (await at(left)) === 120, 'and the left following the right, back to 120');
  await sw.click();
  eq(await sw.evaluate((e) => e.getAttribute('aria-checked')), 'false', 'unlinked');
  await left.evaluate(() => scrollTo(0, 400));
  await new Promise((r) => setTimeout(r, 300));   // a window in which nothing must happen
  eq(await at(right), 120, 'unlinked, the right one stays where it was');
  await sw.click();
  await until(async () => (await at(right)) === (await at(left)), 'linked again, the two meet');
  await over(0);
  await left.evaluate(() => scrollTo(0, 50));
  await until(async () => (await at(right)) === 50, 'and follow each other once more');
  assert(!s.problems.length, s.problems.join('\n'));
});
await check('linked, the preview you scroll leads and the other only follows: a smooth scroll is never pulled back', async () => {
  // It was laggy: the follower's own scroll event scrolled the leader back to where the follower had just been, so a
  // smooth wheel scroll on one side was interrupted at every step.
  await go(s, '/create/');
  await until(() => page.$('.fui-picker__button'), 'the page');
  await clickText(page, '.create-top [role=radio]', 'Both');
  const els = await until(async () => { const fs = await page.$$('iframe.create-frame'); return fs.length === 2 && fs; }, 'two previews');
  const [left, right] = await Promise.all(els.map((f) => f.contentFrame()));
  await until(() => Promise.all([left, right].map((f) => f.evaluate(() => document.documentElement.scrollHeight > innerHeight + 900))).then((r) => r.every(Boolean)), 'both previews drawn');
  const box = await els[0].boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);   // the pointer is over the left one
  const path = await left.evaluate(() => new Promise((done) => {
    const seen = [];
    scrollTo({ top: 800, behavior: 'smooth' });
    const t0 = performance.now();
    const tick = () => { seen.push(Math.round(scrollY)); if (performance.now() - t0 < 1500) requestAnimationFrame(tick); else done(seen); };
    requestAnimationFrame(tick);
  }));
  const back = path.findIndex((y, i) => i && y < path[i - 1]);
  assert(back === -1, `the left one was pulled back at frame ${back}: ${path.slice(Math.max(0, back - 3), back + 3).join(' → ')}`);
  eq(path[path.length - 1], 800, 'the left one arrives');
  await until(async () => Math.round(await right.evaluate(() => scrollY)) === 800, 'the right one follows it there');
  assert(!s.problems.length, s.problems.join('\n'));
});
await check('linked, the preview you are not on never moves the one you are scrolling', async () => {
  // The lag: every scroll of the follower (its own echo of the leader, arriving a frame late) scrolled the leader back
  // to where the follower had been, so a wheel scroll in Firefox stuttered at every step. Here the late echo is made by hand.
  await go(s, '/create/');
  await until(() => page.$('.fui-picker__button'), 'the page');
  await clickText(page, '.create-top [role=radio]', 'Both');
  const els = await until(async () => { const fs = await page.$$('iframe.create-frame'); return fs.length === 2 && fs; }, 'two previews');
  const [left, right] = await Promise.all(els.map((f) => f.contentFrame()));
  await until(() => Promise.all([left, right].map((f) => f.evaluate(() => document.documentElement.scrollHeight > innerHeight + 900))).then((r) => r.every(Boolean)), 'both previews drawn');
  const at = (f) => f.evaluate(() => Math.round(scrollY));
  const box = await els[0].boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel({ deltaY: 400 });
  await until(async () => (await at(left)) > 0 && (await at(right)) === (await at(left)), 'the right following a wheel on the left');
  const leftAt = await at(left);
  await right.evaluate(() => scrollTo(0, 10));   // a follower's late echo
  await new Promise((r) => setTimeout(r, 300));   // a window in which the left must not move
  eq(await at(left), leftAt, 'the left one, under the pointer, stays where it was scrolled to');
  await page.mouse.wheel({ deltaY: 200 });
  await until(async () => (await at(left)) > leftAt && (await at(right)) === (await at(left)), 'the next wheel on the left takes the right with it again');
  assert(!s.problems.length, s.problems.join('\n'));
});
const { styleChoice, overlay: overlayOf } = await import(path.join(DIR, 'create/preset.ts'));
await check('a style sets the whole look, leaves what is locked, and reads Custom once anything in it changes', async () => {
  await go(s, '/create/');
  await until(() => page.$('.fui-picker__button[data-axis="style"]'), 'the style picker');
  eq((await page.$eval('.fui-picker__button[data-axis="style"]', (b) => b.innerText)).split('\n').pop(), 'Washi', 'FinUI as it ships is the style Washi');
  await page.click('.fui-picker__button[data-axis="style"]');
  const blurbs = await page.$$eval('.fui-picker [role=listbox]:not([hidden]) .fui-picker__blurb', (bs) => bs.map((b) => b.textContent));
  eq(blurbs.length, presets.styles.length, 'every style in the list with its line');
  await page.click('.fui-picker [role=listbox]:not([hidden]) [data-option="noir"]');
  const noir = styleChoice(presets, presets.styles.find((x) => x.key === 'noir')).map((o) => o.toString(36)).join('');
  await until(async () => (await page.$eval('.create-code', (e) => e.textContent.trim())) === noir, 'Noir’s code');
  await until(() => inPreview(() => getComputedStyle(document.querySelector('.fui-card__title')).textTransform === 'uppercase'), 'Noir’s headings in capitals');
  await page.click('.fui-picker__button[data-axis="radius"]');
  await page.click('.fui-picker [role=listbox]:not([hidden]) [data-option="large"]');
  await until(async () => (await page.$eval('.fui-picker__button[data-axis="style"]', (b) => b.innerText)).endsWith('Custom'), 'Custom once the radius changed');
  // A locked axis stays as it is when a style is chosen.
  await page.hover('.fui-picker__button[data-axis="radius"]');
  await page.click('.fui-picker__lock[data-axis="radius"]');
  await page.click('.fui-picker__button[data-axis="style"]');
  await page.click('.fui-picker [role=listbox]:not([hidden]) [data-option="arcade"]');
  const code = await page.$eval('.create-code', (e) => e.textContent.trim());
  eq(code[at('radius')], opt('radius', 'large').toString(36), 'the locked radius kept');
  eq(code[at('base')], opt('base', 'dracula').toString(36), 'Arcade’s base');
  assert(!s.problems.length, s.problems.join('\n'));
});

// A choice nobody can see is no choice: every option of a shape or feel axis, and the last of every other, changes how
// something in the preview is drawn, by day or by night.
await check('every choice shows in the preview: each changes how something there is drawn', async () => {
  await go(s, '/create/');
  await until(() => inPreview(() => !!document.querySelector('.blk-focused')), 'the preview');
  const PROPS = ['color', 'background-color', 'background-image', 'border-top-color', 'border-bottom-color', 'border-top-width', 'border-left-width', 'border-top-left-radius',
    'font-family', 'font-weight', 'text-transform', 'letter-spacing', 'box-shadow', 'outline-color', 'outline-width', 'outline-offset', 'stroke-linecap', 'stroke-linejoin',
    'stroke-width', 'padding-top', 'min-height', 'transition-duration', 'transition-timing-function'];
  const look = (css) => inPreview(({ css, props }) => {
    document.querySelector('style[data-preset]').textContent = css;
    let out = '';
    for (const theme of ['light', 'dark']) {
      document.documentElement.dataset.theme = theme;
      // What it settles at, not a transition on its way there from the choice before.
      getComputedStyle(document.body).color;
      for (const a of document.getAnimations()) if (a instanceof CSSTransition) a.finish();
      for (const el of [document.body, ...document.querySelectorAll('.pv *')]) { const cs = getComputedStyle(el); for (const p of props) out += cs.getPropertyValue(p) + '|'; }
    }
    document.documentElement.dataset.theme = 'light';
    return out;
  }, { css, props: PROPS });
  const none = presets.axes.map(() => 0);
  const plain = await look('');
  const unseen = [];
  for (const [a, axis] of presets.axes.entries()) {
    const which = axis.kind === 'tokens' ? axis.options.map((_, o) => o).slice(1) : [axis.options.length - 1];
    for (const o of which) {
      const choice = Object.assign([...none], { [a]: o });
      const css = overlayOf(presets, choice).replaceAll('url("fonts/', `url("${SITE}/fonts/`);
      if ((await look(css)) === plain) unseen.push(`${axis.label}: ${axis.options[o].label}`);
    }
  }
  await inPreview(() => { document.querySelector('style[data-preset]').textContent = ''; });
  assert(!unseen.length, `nothing in the preview changes for ${unseen.join(', ')}`);
});
await check('the page fits a phone: nothing sticks out at 390 px, and the preview is there', async () => {
  const p = await open(390, 844);
  try {
    await go(p, '/create/');
    await until(() => p.page.$('iframe.create-frame'), 'the preview');
    eq(await p.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'the page scrolls sideways');
    assert(!p.problems.length, p.problems.join('\n'));
  } finally { await p.close(); }
});
await check('at every density, setting rows stand apart: a line between two, controls never touching', async () => {
  // Two inputs touched at Spacious: the rows were only spaced inside finstats' Settings.
  const d = at('density');
  for (let o = 0; o < presets.axes[d].options.length; o++) {
    const code = presets.axes.map((_, i) => (i === d ? o : 0).toString(36)).join('');
    await go(s, `/create/?preset=${code}`);
    await until(async () => o === 0 || (await presetIn()).includes(`preset ${code},`), `${code}: the preset in the preview`);
    const gaps = await until(() => inPreview(() => {
      // Two rows of one list: the preview holds several lists, and the first row of one has no line above it.
      const lists = [...document.querySelectorAll('.fui-setting-row__rows')].map((l) => [...l.querySelectorAll(':scope > .fui-setting-row')]);
      const pairs = lists.flatMap((rows) => rows.slice(1).map((r, i) => ({ gap: Math.round(r.querySelector('.fui-setting-row__control').getBoundingClientRect().top - rows[i].querySelector('.fui-setting-row__control').getBoundingClientRect().bottom), line: getComputedStyle(r).borderTopStyle })));
      return pairs.length >= 2 && pairs;
    }), `${code}: the setting rows`);
    for (const g of gaps) {
      assert(g.gap >= 16, `${presets.axes[d].options[o].label}: two controls ${g.gap}px apart`);
      eq(g.line, 'solid', `${presets.axes[d].options[o].label}: a line between two settings`);
    }
  }
});
await check('a font changes the preview’s type and loads its own file; the picker shows each font in itself', async () => {
  await go(s, '/create/');
  await until(() => page.$('.fui-picker__button[data-axis="font"]'), 'the font picker');
  const press = async (sel) => { await page.$eval(sel, (e) => e.scrollIntoView({ block: 'nearest' })); await page.click(sel); };
  await press('.fui-picker__button[data-axis="font"]');
  const shown = await until(() => page.$$eval('.fui-picker [data-option] .fui-swatch--type', (ms) => ms.length && ms.map((m) => getComputedStyle(m).fontFamily)), 'the fonts, each in itself');
  assert(shown.some((f) => f.startsWith('"Lora Variable"')) && shown.some((f) => f.startsWith('"Manrope Variable"')), `the marks: ${shown.slice(0, 4).join(' | ')}`);
  const choose = (o) => press(`.fui-picker [role=listbox]:not([hidden]) [data-option="${o}"]`);   // the open menu: a closed one keeps its options
  await choose('lora');
  await until(() => inPreview(() => getComputedStyle(document.body).fontFamily.startsWith('"Lora Variable"')), 'the preview’s text in Lora');
  await until(() => inPreview(async () => { await document.fonts.ready; return document.fonts.check('16px "Lora Variable"') && [...document.fonts].some((f) => f.family.replace(/"/g, '') === 'Lora Variable' && f.status === 'loaded'); }), 'Lora’s file loaded in the preview');
  await press('.fui-picker__button[data-axis="heading"]');
  await choose('playfair-display');
  await until(() => inPreview(() => getComputedStyle(document.querySelector('.fui-card__title')).fontFamily.startsWith('"Playfair Display Variable"') && getComputedStyle(document.body).fontFamily.startsWith('"Lora Variable"')), 'headings in Playfair Display, text still in Lora');
  assert(!s.problems.length, s.problems.join('\n'));
});
await check('every chart palette keeps neighbouring series apart (OKLab ΔE ≥ 15), under every accent, by day and by night', async () => {
  // Forest's green and lime were ΔE 4.5 apart, and Accent & grey went white on white under Ink.
  const a = at('accent'), c = at('charts');
  await go(s, '/create/');
  await until(() => inPreview(() => document.querySelectorAll('.blk-legend .blk-key').length >= 4), 'the legend');
  const { overlay } = await import(path.join(DIR, 'create/preset.ts'));
  const close = [];
  for (let ci = 0; ci < presets.axes[c].options.length; ci++) {
    for (let ai = 0; ai < presets.axes[a].options.length; ai++) {
      const choice = presets.axes.map((_, i) => (i === a ? ai : i === c ? ci : 0));
      const found = await inPreview((css) => {
        document.querySelector('style[data-preset]').textContent = css;
        const out = [];
        for (const theme of ['light', 'dark']) {
          document.documentElement.dataset.theme = theme;
          const lab = [...document.querySelector('.blk-legend').querySelectorAll('.blk-key')].map((k) => {
            const [r, g, b] = getComputedStyle(k).backgroundColor.match(/\d+(\.\d+)?/g).slice(0, 3).map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
            const [l, m, s] = [0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b].map(Math.cbrt);
            return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
          });
          for (let i = 0; i < 3; i++) {
            const d = 100 * Math.hypot(...lab[i].map((v, k) => v - lab[i + 1][k]));
            if (d < 15) out.push(`${theme}: series ${i + 1} and ${i + 2} are ΔE ${d.toFixed(1)} apart`);
          }
        }
        document.documentElement.dataset.theme = 'light';
        return out;
      }, overlay(presets, choice));
      for (const f of found) close.push(`${presets.axes[c].options[ci].label} with ${presets.axes[a].options[ai].label}, ${f}`);
    }
  }
  assert(!close.length, close.join('\n'));
});

await s.close();
await browser.close();
server.close();
fs.rmSync(SITE_DIR, { recursive: true, force: true });
execFileSync('true');
finish();
