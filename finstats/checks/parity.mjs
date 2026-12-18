// Visual parity for the finui rebuild: a full-page screenshot of every page, both themes, desktop and phone, from the
// seeded instance. `qa/run.sh parity` writes them to .cache/parity/<QA_PARITY_SET> (default "current"); the first run,
// with QA_PARITY_SET=baseline, is the reference everything after is compared with (tool/parity-diff.py). Never committed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { BASE, call, waitForTask } from './lib.mjs';

const sql = (q) => execFileSync('sqlite3', ['-readonly', process.env.QA_DB, q], { encoding: 'utf8' }).trim();
const ADMIN = process.env.ADMIN_ID;
const series = sql("select id from items where type='Series' order by name limit 1"), movie = sql("select id from items where type='Movie' order by name limit 1");
const episode = sql("select id from items where type='Episode' order by series_id, parent_index_number, index_number limit 1");
const library = sql('select id from libraries order by name limit 1'), person = sql('select person_id from item_people order by person_id limit 1');
const SETTINGS = ['access', 'account', 'backups', 'collection', 'connections', 'import', 'jellyfin', 'keys', 'network', 'notifications', 'public', 'security', 'system', 'tasks', 'unlinked'];
const SERVER = ['overview', 'jobs', 'devices', 'plugins', 'health', 'log', 'audit'];
const ROUTES = ['/', '/recap?year=2025', '/activity?days=0', '/users', `/users/${ADMIN}?days=0`, `/users/${ADMIN}/timeline`, `/users/${ADMIN}/watchlist`, '/libraries',
  `/libraries/${library}?days=0`, `/items/${series}?days=0`, `/items/${movie}?days=0`, `/items/${episode}?days=0`, `/people/${person}?days=0`, '/playback?days=0', '/pipeline?days=30',
  '/pipeline?tab=requests', '/pipeline?tab=downloads', '/together?days=30', '/security?days=0', '/changelog', '/licenses', '/settings/tasks/sync_libraries',
  '/server/health?kind=unidentified', '/this-page-does-not-exist',
  ...SETTINGS.map((k) => `/settings/${k}`), ...SERVER.map((k) => `/server/${k}`), ...(process.env.QA_PARITY_EXTRA || '').split(',').filter(Boolean)];
const BROWSER = process.env.QA_BROWSER || ['/usr/bin/brave-origin', '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/brave'].find((p) => fs.existsSync(p));
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '.cache', 'parity', process.env.QA_PARITY_SET || 'current');
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });

// The same seed the browser stage gives its instances: library health worked out, a watchlist, a published profile.
execFileSync('sqlite3', [process.env.QA_DB, "INSERT INTO settings(key, value) VALUES ('health_computed_at', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value"]);
await call('/api/tasks/sync_changes/run', { method: 'POST' }); await waitForTask('sync_changes');
for (const body of [{ item_id: sql("select id from items where name='Northern Static' and type='Movie'") }, { item_id: sql("select id from items where name='Low Orbit' and type='Series'") }]) await call('/api/me/watchlist', { method: 'POST', body });
await call('/api/settings', { method: 'PUT', body: { public_profiles: true } });
const pub = (await call('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: true, display_name: 'Sam S.', sections: { totals: true, habits: true, recent: true, recap: true } } })).json;
const publicPath = pub && pub.url ? pub.url.replace(/^https?:\/\/[^/]+/, '') : null;

const browser = await puppeteer.launch({ executablePath: BROWSER, headless: 'new', args: ['--no-first-run', '--disable-extensions', '--no-sandbox', '--hide-scrollbars', '--font-render-hinting=none'] });
const name = (route, theme, w) => `${route === publicPath ? 'public-profile' : route.replace(/^\//, '').replace(/[^a-z0-9]+/gi, '_') || 'dashboard'}--${theme}-${w}.png`;
async function shoot(route, theme, [w, h], token = process.env.ADMIN_TOKEN) {
  const ctx = await browser.createBrowserContext(); const page = await ctx.newPage();
  try {
    await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: theme }]);
    await page.evaluateOnNewDocument((t) => { try { localStorage.setItem('finstats.theme', t); localStorage.setItem('finstats.welcomed', '1'); } catch { /* no storage */ } }, theme);
    if (token) await page.setCookie({ name: 'finstats_session', value: token, domain: '127.0.0.1', path: '/' });
    await page.goto(BASE + route, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForFunction(() => !document.querySelector('main .fui-skeleton, .fui-skeleton'), { timeout: 10000 }).catch(() => {});
    await page.evaluate(() => document.fonts.ready);
    // What appears as it scrolls into view (the recap reveals its chapters), scrolled through once.
    // Only there: the timeline pages in more of itself as it scrolls, and would grow by however far the scroll got.
    if (route.startsWith('/recap')) await page.evaluate(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += 500) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 25)); } scrollTo(0, 0); });
    // Every picture, whether or not it is in view: lazy ones (the recap's cards are drawn by the server) arrive in one run and not the next.
    await page.evaluate(async () => {
      const imgs = [...document.images];
      for (const i of imgs) i.loading = 'eager';
      await Promise.race([Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; })))), new Promise((r) => setTimeout(r, 15000))]);
    });
    // …but the cards the server draws for a public profile take their turn two at a time, and their look is card.rs', not
    // finui's: they are hidden, the page around them is compared.
    await page.evaluate(() => { for (const i of document.images) if (/\/u\/[^/]+\/(recap|card)/.test(i.src)) i.style.visibility = 'hidden'; });
    await new Promise((r) => setTimeout(r, 500));
    await page.screenshot({ path: path.join(OUT, name(route, theme, w)), fullPage: true });
  } finally { await ctx.close(); }
}
const jobs = [];
for (const route of ROUTES) for (const theme of ['light', 'dark']) for (const size of [[1440, 900], [390, 800]]) jobs.push([route, theme, size]);
if (publicPath) for (const theme of ['light', 'dark']) for (const size of [[1440, 900], [390, 800]]) jobs.push([publicPath, theme, size, null]);
let done = 0; const failed = [];
const WORKERS = 5;
await Promise.all(Array.from({ length: WORKERS }, async () => {
  while (jobs.length) {
    const [route, theme, size, token] = jobs.shift();
    try { await shoot(route, theme, size, token === null ? null : process.env.ADMIN_TOKEN); done++; } catch (e) { failed.push(`${route} ${theme} ${size[0]}: ${e.message}`); }
  }
}));
await browser.close();
console.log(`  ${done} screenshots in ${OUT}${publicPath ? '' : ' (no public profile could be published)'}`);
if (failed.length) { console.log(failed.map((f) => '  ✗ ' + f).join('\n')); process.exit(1); }
