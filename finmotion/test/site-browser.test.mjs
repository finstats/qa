// The built site in a real browser, served as GitHub Pages may serve it: plain files, from a folder under the root. Every
// page opens without a complaint, every example is drawn, and what the site says it does happens.
// node --test qa/test/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { BROWSER, DIR, FINUI, puppeteer } from './lab/lab.mjs';

let port;   // whichever is free
const UNDER = '/some/folder/';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const keys = [...fs.readFileSync(path.join(DIR, 'site/pages.ts'), 'utf8').matchAll(/^\s*key: '([a-z-]+)'/gm)].map((m) => m[1]);

let server, browser, page;
const complaints = [];
before(async () => {
  const { build } = await import(path.join(DIR, 'tools/build-site.mjs'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'finmotion-site-'));
  await build(out, { finui: FINUI });
  server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const file = path.join(out, pathname.startsWith(UNDER) ? pathname.slice(UNDER.length) || 'index.html' : 'nowhere');
    if (!fs.existsSync(file)) {
      complaints.push(`not there: ${req.url}`);
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'text/plain' });
    res.end(fs.readFileSync(file));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  ({ port } = server.address());
  browser = await (await puppeteer()).launch({ executablePath: BROWSER, headless: true, args: ['--no-sandbox'], defaultViewport: { width: 1280, height: 900 } });
  page = await browser.newPage();
  page.on('console', (m) => { if (['error', 'warn'].includes(m.type())) complaints.push(m.text()); });
  page.on('pageerror', (e) => complaints.push(e.message));
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  await page.goto(`http://127.0.0.1:${port}${UNDER}`);
  await page.waitForSelector('.site-hero');
});
after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  server?.close();
});

const go = async (route) => {
  await page.evaluate((hash) => { location.hash = hash; }, `#/${route}`);
  await page.waitForFunction((r) => document.querySelector('main').textContent && location.hash === `#/${r}`, {}, route);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
};
const none = () => assert.deepEqual(complaints.splice(0), []);

test('every page opens, draws its example and shows its source, and nothing is wider than the window, on a phone either', async () => {
  for (const width of [1280, 390]) {
    await page.setViewport({ width, height: 900 });
    for (const key of ['', 'parts', 'springs', ...keys.map((k) => `part/${k}`)]) {
      await go(key);
      const seen = await page.evaluate(() => ({
        heading: document.querySelector('h1')?.textContent,
        drawn: document.querySelector('.site-stage > *')?.childElementCount,
        source: document.querySelector('.site-docs pre')?.textContent ?? '',
        current: document.querySelector('.site-side [aria-current]')?.textContent,
        over: document.documentElement.scrollWidth - innerWidth,
      }));
      assert.ok(seen.heading, `${key} has its heading`);
      assert.ok(seen.over <= 0, `${key} at ${width}: ${seen.over} px too wide`);
      if (key.startsWith('part/')) {
        assert.ok(seen.drawn > 0, `${key} draws its example`);
        assert.equal(seen.source, fs.readFileSync(path.join(DIR, `examples/${key.slice(5)}.tsx`), 'utf8'), `${key} shows its example as it stands`);
        assert.ok(seen.current, `${key} is marked in the list`);
      }
    }
  }
  await page.setViewport({ width: 1280, height: 900 });
  none();
});

test('an example does what its page says, pressed as a person presses', async () => {
  await go('part/stat-tile');
  const rolling = () => page.$$eval('.fm-odometer__reels', (all) => all.length);
  assert.equal(await rolling(), 3, 'fm-roll rolls up as it is seen');
  await page.waitForFunction(() => !document.querySelector('.fm-odometer__reels'));
  await page.click('.site-stage button');
  assert.ok(await rolling() > 0, 'another week rolls');

  await go('part/flip');
  const order = () => page.$$eval('.site-stage li', (all) => all.map((li) => li.textContent.split(' ')[0]).join());
  assert.equal(await order(), 'carol,alice,bob,dave');
  await page.click('.site-stage [role="radio"]:last-child');
  assert.equal(await order(), 'bob,dave,alice,carol');
  assert.equal(await page.$$eval('.site-stage li', (all) => all.filter((li) => li.getAnimations().length).length), 4, 'each on its way');

  await go('part/toast');
  for (let i = 0; i < 3; i++) await page.click('.site-stage button');
  await page.hover('.fui-toast');
  await page.waitForFunction(() => [...document.querySelectorAll('.fui-toast')].every((card) => !card.inert));

  await go('part/drawer');
  await page.click('.site-stage button');
  await page.waitForSelector('.fui-drawer--bottom');
  await page.waitForFunction(() => !document.querySelector('.fui-drawer--bottom').getAnimations().length);
  const head = await page.$eval('.fui-modal__title', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + 5, y: r.top + 5 }; });
  await page.mouse.move(head.x, head.y);
  await page.mouse.down();
  await page.mouse.move(head.x, head.y + 180, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => !document.querySelector('.fui-drawer'), { timeout: 4000 });
  none();
});

test('on Preact the page is written as React writes it: what the keyboard stops at, and a spelling nobody checks', async () => {
  for (const key of ['heatmap', 'donut-chart', 'field']) {
    await go(`part/${key}`);
    const wrong = await page.$$eval('main *', (all) => all.filter((el) => el.getAttributeNames().includes('tabIndex')).length);
    assert.equal(wrong, 0, `${key}: a tabIndex the browser does not know`);
  }
  assert.equal(await page.$eval('.fui-field__input', (input) => input.getAttribute('spellcheck')), 'false');
  await go('part/heatmap');
  await page.focus('.fui-heatmap__box');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('tabindex')), '0');
  none();
});

test('FinUI’s Motion choice sets the pace on the page, and the switch takes FinMotion off: FinUI as it ships, and on again', async () => {
  await go('springs');
  const pace = () => page.$$eval('.fui-facts__item:last-child dd', (all) => all.map((dd) => dd.textContent).join(' '));
  const choose = (i) => page.click(`.site-controls [role="radio"]:nth-child(${i})`);
  assert.equal(await pace(), '708 ms 433 ms 958 ms 1250 ms');
  await choose(4);
  await page.waitForFunction(() => document.querySelector('.fui-facts__item:last-child dd').textContent === '0 ms');
  await choose(1);
  await page.waitForFunction(() => document.querySelector('.fui-facts__item:last-child dd').textContent === '708 ms');

  await go('part/tabs');
  const lined = () => page.$$eval('.fm-tabs__line', (all) => all.length);
  assert.equal(await lined(), 1);
  await page.click('.site-controls [role="switch"]');
  assert.equal(await lined(), 0);
  assert.notEqual(await page.$eval('.site-stage [aria-selected="true"]', (tab) => getComputedStyle(tab).borderBottomColor), 'rgba(0, 0, 0, 0)', 'FinUI’s own edge is back');
  assert.match(await page.$eval('main', (main) => main.textContent), /FinMotion is off/);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('role')), 'switch', 'the switch keeps the focus');
  await page.reload();
  await page.waitForSelector('.site-stage');
  assert.equal(await lined(), 0, 'off is kept');
  await page.click('.site-controls [role="switch"]');
  assert.equal(await lined(), 1);
  none();
});

test('the theme is chosen in the bar and kept, and a device that asks for stillness is told why nothing moves', async () => {
  await page.focus('.fui-top-bar [role="slider"]');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.reload();
  await page.waitForSelector('.site-stage');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.waitForFunction(() => document.querySelector('main').textContent.includes('Your device asks for reduced motion'));
  await go('part/stat-tile');
  assert.equal(await page.$$eval('.fm-odometer__reels', (all) => all.length), 0);
  none();
});
