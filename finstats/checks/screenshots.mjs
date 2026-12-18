// Regenerates the README screenshots from the generated demo data. Run through `qa/run.sh screenshots`,
// which starts a throwaway instance with the showcase data (`qa-seed showcase`) first.
//
// Each entry says which page, at which size, and what has to be on screen before the picture is taken.
// To add a screenshot: add an entry here, reference it from a page of the docs repository (assets/screenshots/<name>.png), or from the README by its published address.
import fs from 'node:fs'; import path from 'node:path';
import puppeteer from 'puppeteer-core';

import os from 'node:os'; import { execFileSync } from 'node:child_process';

const BASE = process.env.BASE, OUT = process.env.SHOTS_OUT;
const BROWSER = process.env.QA_BROWSER || ['/usr/bin/brave-origin', '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/brave'].find((p) => fs.existsSync(p));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// SHOTS_ONLY=tautulli,recap retakes just those; SHOTS_ONLY=gallery the whole gallery.
const ONLY = (process.env.SHOTS_ONLY || '').split(',').map((x) => x.trim()).filter(Boolean);

// A Tautulli backup with invented Plex accounts, enough of a backup for the wiring board: the three tables `tautulli::open`
// asks for, and a history whose counts and years the board prints. Plex names are not Jellyfin's (that is the point of
// the board): two accounts are one person here, two people never moved to Jellyfin, and one only ever played music.
const PLEX = [
  // [user id, username, friendly name, films and episodes, first year, last year, Jellyfin user it is wired to]
  [4101, 'alexr', 'Alex', 412, 2021, 2025, 'alex'],
  [4102, 'grandpa.ken', 'Grandpa Ken', 38, 2022, 2024, null],
  [4103, 'jonas_k', null, 233, 2021, 2025, 'jonas'],
  [4104, 'livingroom', 'Living Room', 96, 2023, 2025, 'alex'],
  [4105, 'mariasofia', null, 318, 2020, 2025, 'maria'],
  [4106, 'music.mike', 'Mike', 0, 2023, 2024, null],
  [4107, 'priya.r', 'Priya', 147, 2022, 2025, 'priya'],
  [4108, 'tomasz_88', null, 21, 2024, 2024, null],
];
function tautulliBackup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-tautulli-')), file = path.join(dir, 'tautulli.db');
  const q = (v) => v == null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`;
  const at = (year) => Math.floor(Date.UTC(year, 2, 1) / 1000);
  const users = PLEX.map(([id, name, friendly]) => `(${id}, ${q(name)}, ${q(friendly)}, ${q(name + '@example.com')}, 'SHOT-TOKEN')`).join(', ');
  // One viewing per row, spread evenly between the first and the last year; a music-only account gets tracks.
  const plays = PLEX.map(([id, name, , n, from, to]) => `
    WITH RECURSIVE k(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM k WHERE i + 1 < ${n || 40})
    INSERT INTO session_history(reference_id, rating_key, started, stopped, user_id, user, media_type)
      SELECT NULL, i + 1, ${at(from)} + i * ((${at(to) + 280 * 86400} - ${at(from)}) / ${n || 40}), ${at(from)} + i * ((${at(to) + 280 * 86400} - ${at(from)}) / ${n || 40}) + 5400,
             ${id}, ${q(name)}, ${n ? "CASE WHEN i % 3 = 0 THEN 'movie' ELSE 'episode' END" : "'track'"} FROM k;`).join('\n');
  execFileSync('sqlite3', [file, `
    CREATE TABLE users (id INTEGER PRIMARY KEY, user_id INTEGER UNIQUE, username TEXT, friendly_name TEXT, email TEXT, user_token TEXT);
    INSERT INTO users(user_id, username, friendly_name, email, user_token) VALUES ${users};
    CREATE TABLE session_history (id INTEGER PRIMARY KEY, reference_id INTEGER, rating_key INTEGER, started INTEGER, stopped INTEGER, user_id INTEGER, user TEXT, media_type TEXT);
    CREATE TABLE session_history_metadata (id INTEGER PRIMARY KEY);
    ${plays}
    UPDATE session_history SET reference_id = id;`]);
  const bytes = fs.readFileSync(file);
  fs.rmSync(dir, { recursive: true, force: true });
  return bytes;
}

const SHOTS = [
  { name: 'dashboard', size: [1440, 900], path: '/', ready: '.np-section [data-np-key], .fui-stat-tile__grid', settle: 2200,
    expect: (t) => /Now playing/.test(t) && /Watch time/.test(t) },
  { name: 'playback', size: [1440, 900], path: '/playback?days=90', ready: '.fui-card svg', settle: 1800,
    expect: (t) => /Direct play|Transcode/.test(t) },
  { name: 'security', size: [1440, 1180], path: '/security?days=90', ready: '.wm-dot', settle: 1500,
    // draw the impossible trip (home, then New York twenty minutes later) on the map
    before: async (page) => {
      await page.evaluate(() => [...document.querySelectorAll('.alert-row')].find((r) => /Impossible travel/.test(r.textContent) && /New York/.test(r.textContent)).querySelector('button').click());
      await page.waitForSelector('.wm-route', { timeout: 8000 }); await page.evaluate(() => window.scrollTo(0, 0));
    },
    expect: (t) => /Where people watch from/.test(t) && /Impossible travel/.test(t) },
  { name: 'pipeline', size: [1440, 1160], path: '/pipeline?tab=requests', ready: 'table.requests tbody tr', settle: 1500,
    expect: (t) => /Titles asked for/.test(t) && /Typical wait/.test(t) },
  // No year in the address: the recap opens on the year that is "ready", exactly as it does for a user.
  { name: 'recap', size: [1220, 1240], path: '/recap', ready: '.rc-wave-bar', settle: 3200,
    expect: (t) => /replayed/.test(t) },
  { name: 'timeline', size: [840, 1180], path: '/activity?days=0&q=Harbour%20Street', ready: 'main table tbody tr', settle: 600,
    // the showcase play: newest finished Harbour Street play, recorded live, with a timeline
    before: async (page) => {
      await page.evaluate(() => [...document.querySelectorAll('main table tbody tr')].find((r) => !r.classList.contains('is-live') && /Episode 4/.test(r.textContent)).click());
      await page.waitForSelector('[role="dialog"] .tl-detail, [role="dialog"] .timeline', { timeout: 8000 }); await wait(900);
    },
    expect: (t) => /Play details/.test(t) && /Skipped|Paused/.test(t) && /Recorded by FinStats/.test(t) },
  // The Tautulli wiring board half-way through: most wires in, two Plex users into one person, two left behind, and
  // Jellyfin users nobody on Plex was. The backup is uploaded the way the page does it, and the wires drawn with clicks.
  // The Jellystat and Streamystats cards above it are put away, so the board sits under the section's own heading.
  { name: 'tautulli', size: [1440, 900], path: '/settings/import', ready: '#import-tautulli .wire-board', settle: 900,
    setup: async () => {
      const r = await fetch(BASE + '/api/import/tautulli', { method: 'POST', body: tautulliBackup(), headers: { cookie: 'finstats_session=' + process.env.ADMIN_TOKEN } });
      if (!r.ok) throw new Error(`the Tautulli upload answered ${r.status}`);
    },
    before: async (page) => {
      const ids = Object.fromEntries((await page.$$eval('#import-tautulli .wire-socket', (s) => s.map((x) => [x.closest('.wire-row').querySelector('.wire-name').textContent.trim(), x.dataset.jf]))));
      for (const [plex, , , , , , jf] of PLEX) {
        if (!jf) continue;
        if (!ids[jf]) throw new Error(`the board has no Jellyfin user ${jf}`);
        await page.click(`#import-tautulli .wire-plug[data-plex="${plex}"]`);
        await page.click(`#import-tautulli .wire-socket[data-jf="${ids[jf]}"]`);
      }
      await page.evaluate(() => {
        for (const id of ['import-jellystat', 'import-streamystats']) document.getElementById(id).hidden = true;
        document.activeElement?.blur(); window.scrollTo(0, 0);
      });
      await page.mouse.move(5, 5);
    },
    expect: (t) => /Connect the wires/i.test(t) && /5 of 8 Plex users connected/.test(t) && /the rest stay behind/.test(t) },
  { name: 'api-keys', size: [1440, 900], path: '/settings/keys', ready: '.key-item', settle: 1200,   // on the docs' settings page
    expect: (t) => /Kitchen dashboard/.test(t) && /Not started/.test(t) && /Make a key/.test(t) },
];

// The gallery (assets/screenshots/gallery/ in the docs repository): every menu style there is, on the desktop and on a phone, each on another page so
// the set is a tour of finstats as well. Not all of them are in the README; they are there to be picked from.
// A style is this browser's choice in localStorage (state.js), so `storage` is all a shot needs to wear one.
const sqlOne = (q) => execFileSync('sqlite3', [process.env.QA_DB, q]).toString().trim();
const titleId = (name, type) => sqlOne(`select id from items where name = '${name}' and type = '${type}' and removed = 0 limit 1`);
const harbour = () => '/items/' + titleId('Harbour Street', 'Series'), glasshouse = () => '/items/' + titleId('Glasshouse', 'Movie');
const profile = () => '/users/' + process.env.ADMIN_ID;
const any = () => true;
const desk = (style, where, ready, more = {}) => ({ name: `desktop-${style}`, dir: 'gallery', size: [1440, 900], path: where, ready, settle: 1400,
  storage: { 'finstats.desktopNav': style }, menu: `.fui-desktop-nav--${style}`, expect: any, ...more });
const phone = (style, where, ready, more = {}) => ({ name: `mobile-${style}`, dir: 'gallery', size: [390, 844], phone: true, path: where, ready, settle: 1400,
  storage: { 'finstats.mobileNav': style }, menu: `.fui-mobile-nav--${style}`, expect: any, ...more });
// A phone menu opens from its own button: the tab bar's More, the arc's corner button, the address pill, or the top bar's menu.
const openPhoneMenu = async (page) => {
  await page.evaluate(() => [...document.querySelectorAll('.fui-mobile-nav__trigger')].find((b) => b.getClientRects().length).click());
  await page.waitForSelector('.fui-mobile-nav.is-open', { timeout: 5000 });
};
const opened = (style, where, ready, more = {}) => phone(style, where, ready, { name: `mobile-${style}-open`, before: openPhoneMenu, ...more });
SHOTS.push(
  desk('sidebar', profile, 'main .fui-card'),
  desk('grouped', '/together', 'main .fui-card'),
  desk('rail', harbour, 'main h1'),
  desk('rail', harbour, 'main h1', { name: 'desktop-rail-open', before: async (page) => { await page.hover('.fui-desktop-nav__frame'); } }),
  desk('search', '/users', 'main table tbody tr'),
  desk('dock', '/libraries', 'main .fui-card'),
  desk('command', '/activity', 'main table tbody tr'),
  desk('command', '/activity', 'main table tbody tr', { name: 'desktop-command-open',
    before: async (page) => { await page.click('.fui-desktop-nav__trigger'); await wait(500); await page.keyboard.type('harb', { delay: 60 }); await wait(900); } }),
  desk('pinned', '/pipeline?tab=upcoming', 'main .fui-card'),
  desk('tiles', '/security?days=90', '.wm-dot'),
  desk('grouped', '/settings/appearance', 'main .fui-card', { name: 'desktop-grouped-right', storage: { 'finstats.desktopNav': 'grouped', 'finstats.desktopNavSide': 'right' }, menu: '.fui-desktop-nav--right' }),
  phone('tabs', '/', '.fui-stat-tile__grid'),
  opened('tabs', '/', '.fui-stat-tile__grid'),
  phone('peek', glasshouse, 'main h1'),
  opened('peek', '/playback', 'main .fui-card svg'),
  phone('full', '/recap', '.rc-wave-bar'),
  opened('full', '/recap', '.rc-wave-bar'),
  phone('arc', '/activity', 'main table tbody tr, main .fui-card'),
  opened('arc', '/activity', 'main table tbody tr, main .fui-card'),
  phone('address', profile, 'main .fui-card'),
  opened('address', profile, 'main .fui-card'),
);
// Every page (assets/screenshots/pages/desktop|mobile/ in the docs repository), whole, top to bottom, in 256 colours (`qa-check squeeze`): a
// reference, not README material. Each page
// once, in its default view (Settings and Server on the section they open on, not every section) and in the default menu.
const sqlRow = (q) => sqlOne(q) || (() => { throw new Error(`the demo data has nothing for: ${q}`); })();
const libraryId = (name) => sqlRow(`select id from libraries where name = '${name}'`);
const episodeId = () => sqlRow("select id from items where type = 'Episode' and series_name = 'Harbour Street' and parent_index_number = 3 and index_number = 4 and removed = 0");
const personId = () => sqlRow('select person_id from item_people group by person_id order by count(*) desc limit 1');
const PAGES = [
  ['dashboard', '/', '.fui-stat-tile__grid'],
  // Simple mode, as a browser that chose it in Appearance sees it: a bar across the top and no status bar to show a version in.
  ['simple-home', '/', '#simple-stats .fui-stat-card', { storage: { 'finstats.layout': 'simple' }, noVersion: true }],
  ['simple-history', '/history', '#simple-history tbody tr', { storage: { 'finstats.layout': 'simple' }, noVersion: true }],
  ['simple-graphs', '/graphs', '#simple-graphs .fui-chart svg', { storage: { 'finstats.layout': 'simple' }, noVersion: true }],
  ['recap', '/recap', '.rc-wave-bar'],
  // The year as a story, on its last slide: the card to save. It lies over the whole window, status bar included.
  ['play-your-year', '/recap?year=2025', '.rc-play', { full: false, noVersion: true, settle: 3500, before: async (page) => {
    await page.click('.rc-play'); await page.waitForSelector('.st[role="dialog"]', { timeout: 8000 }); await wait(400);
    for (let i = 0; i < 80 && await page.$eval('.st', (e) => e.dataset.slide) !== 'outro'; i++) { await page.keyboard.press('ArrowRight'); await wait(60); }
    if (await page.$eval('.st', (e) => e.dataset.slide) !== 'outro') throw new Error('the story never reached its last slide');
  } }],
  ['activity', '/activity', 'main table tbody tr'],
  ['together', '/together', 'main .fui-card'],
  ['users', '/users', 'main table tbody tr'],
  ['user', profile, 'main .fui-card'],
  ['user-timeline', () => profile() + '/timeline', 'main h1'],
  ['user-watchlist', () => profile() + '/watchlist', 'main h1'],
  ['libraries', '/libraries', 'main .fui-card'],
  ['library', () => '/libraries/' + libraryId('Shows'), 'main .fui-card'],
  ['library-titles', () => `/libraries/${libraryId('Movies')}/titles`, 'main h1'],
  ['title-film', glasshouse, 'main h1'],
  ['title-series', harbour, 'main h1'],
  ['title-episode', () => '/items/' + episodeId(), 'main h1'],
  ['people', '/people', 'main h1'],
  ['person', () => '/people/' + personId(), 'main h1'],
  ['playback', '/playback?days=90', 'main .fui-card svg'],
  ['pipeline-requests', '/pipeline?tab=requests', 'table.requests tbody tr'],
  ['pipeline-upcoming', '/pipeline?tab=upcoming', 'main .fui-card'],
  ['pipeline-downloads', '/pipeline?tab=downloads', 'main .fui-card'],
  ['server', '/server', 'main .fui-card'],
  ['security', '/security?days=90', '.wm-dot'],
  ['settings', '/settings', 'main .fui-card'],
  // Two pages of text as long as the project's history: their first screen, since whole they are 5 to 14 MB. The patch
  // notes quote the word "null" on purpose (a fix in an old release), so they are not held to that check.
  ['patch-notes', '/changelog', 'main h1', { quotesNull: true, full: false }],
  ['licenses', '/licenses', 'main h1', { full: false }],
  ['not-found', '/no-such-page', 'main h1'],
  // Signed out: the sign-in page has no status bar to show a version in.
  ['sign-in', '/login', 'form', { signedOut: true, noVersion: true }],
];
for (const phoneShot of [false, true]) {
  for (const [name, where, ready, more = {}] of PAGES) {
    SHOTS.push({ name, dir: `pages/${phoneShot ? 'mobile' : 'desktop'}`, size: phoneShot ? [390, 844] : [1440, 900], phone: phoneShot, full: true, squeeze: true,
      path: where, ready, settle: 1600, expect: any, ...more });
  }
}
// What a shot's storage may have set, cleared before the next one wears its own.
const NAV_KEYS = ['finstats.desktopNav', 'finstats.desktopNavSide', 'finstats.desktopNavPins', 'finstats.mobileNav', 'finstats.searchMode', 'finstats.layout'];

const version = (await (await fetch(BASE + '/api/status')).json()).version;
const browser = await puppeteer.launch({ executablePath: BROWSER, headless: 'new', args: ['--no-first-run', '--disable-extensions', '--no-sandbox', '--force-color-profile=srgb', '--font-render-hinting=none'] });
const page = await browser.newPage();
// The docs are in English, and FinStats reads in the browser's language: headless Chromium says en-US whatever --lang says.
await page.evaluateOnNewDocument(() => { Object.defineProperty(navigator, 'languages', { get: () => ['en-GB', 'en'] }); Object.defineProperty(navigator, 'language', { get: () => 'en-GB' }); });
// The README's pictures are the dark theme; headless Chromium reports a light device, which finstats now follows.
await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
const problems = [];
page.on('pageerror', (e) => problems.push('exception: ' + e.message));
const SESSION = { name: 'finstats_session', value: process.env.ADMIN_TOKEN, domain: '127.0.0.1', path: '/' };
await page.setCookie(SESSION);
// A first-time visitor's "unread patch notes" dot does not belong in a product shot.
await page.evaluateOnNewDocument((v) => { try { localStorage.setItem('finstats.seenVersion', v); localStorage.setItem('finstats.welcomed', '1'); localStorage.setItem('finstats.days', '30'); } catch { /* ignore */ } }, version);

// A whole page is taken by making the window as tall as the page, not with Puppeteer's fullPage: that paints beyond the
// window, so the sidebar, the status bar and a phone's tab bar stayed where the first screen had them, half way down the
// picture, and nothing below the first screen was ever in view: lazy posters never loaded and the recap's chapters, which
// come in as they are scrolled to, were not there. A page that grows with the window (something sized in vh) stops after
// a few rounds, and no picture is taller than MAX_TALL.
const MAX_TALL = 14000;
async function stretch(page) {
  for (let round = 0; round < 4; round++) {
    const tall = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight));
    const vp = page.viewport();
    if (tall <= vp.height || vp.height >= MAX_TALL) break;
    await page.setViewport({ ...vp, height: Math.min(tall, MAX_TALL) });
    // Every picture the taller window brought into view, loaded or failed (never network idle: now playing polls for ever).
    await page.waitForFunction(() => [...document.images].every((i) => i.complete || !i.getClientRects().length), { timeout: 15000, polling: 200 }).catch(() => {});
    await wait(700);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
}

let failed = 0;
// localStorage needs a page of finstats' own origin before the first shot sets anything in it.
await page.goto(BASE + '/api/status');
for (const s of SHOTS.filter((x) => !ONLY.length || ONLY.some((o) => o === x.name || (x.dir && (x.dir + '/').startsWith(o.replace(/\/?$/, '/')))))) {
  const name = path.join(s.dir || '', s.name + '.png'), file = path.join(OUT, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const before = fs.existsSync(file) ? fs.statSync(file).size : 0;
  try {
    if (s.setup) await s.setup();
    if (s.signedOut) await page.deleteCookie({ name: 'finstats_session', domain: '127.0.0.1' });
    await page.evaluate((keys, set) => { for (const k of keys) localStorage.removeItem(k); for (const [k, v] of Object.entries(set)) localStorage.setItem(k, v); }, NAV_KEYS, s.storage || {});
    // A phone is a phone to the page: twice the pixels, touch, and the coarse pointer the menus and toggles ask about.
    await page.setViewport({ width: s.size[0], height: s.size[1], deviceScaleFactor: s.phone ? 2 : 1, isMobile: !!s.phone, hasTouch: !!s.phone });
    await page.goto(BASE + (typeof s.path === 'function' ? s.path() : s.path), { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForSelector(s.ready, { timeout: 15000 });
    if (s.menu && !(await page.$(s.menu))) throw new Error(`the menu is not ${s.menu}`);
    if (s.before) await s.before(page);
    await wait(s.settle);
    const text = await page.evaluate(() => document.body.innerText);
    if (!s.expect(text)) throw new Error('the page does not show what this screenshot is about');
    if (!s.quotesNull && /\b(null|undefined|NaN)\b/.test(await page.evaluate(() => (document.querySelector('main') || document.body).innerText))) throw new Error('the page prints null/undefined/NaN');
    // A phone's menu takes the status bar's place (below 820 px), so only the desktop can be held to the version.
    if (!s.phone && !s.noVersion && !text.includes('v' + version)) throw new Error(`the status bar does not show v${version}`);
    const broken = await page.evaluate(() => [...document.images].filter((i) => i.complete && i.naturalWidth === 0 && i.getClientRects().length).length);
    if (broken) throw new Error(`${broken} image(s) did not load`);
    if (s.full) await stretch(page);
    await page.screenshot({ path: file });
    // Whole pages are heavy as the browser writes them (20 MB the set); 256 colours look the same and weigh a quarter.
    if (s.squeeze) execFileSync(path.join(process.env.QA_TOOLS, 'qa-check'), ['squeeze', file]);
    const kb = (n) => (n / 1024).toFixed(0) + ' KB';
    console.log(`  \x1b[32m✓\x1b[0m ${name}  ${s.size.join('×')}${s.phone ? ' @2x' : ''}  ${kb(fs.statSync(file).size)}${before ? `  (was ${kb(before)})` : '  (new)'}`);
  } catch (e) { failed++; console.log(`  \x1b[31m✗\x1b[0m ${name}: ${e.message}`); }
  finally { if (s.signedOut) await page.setCookie(SESSION); }
}
if (problems.length) { failed++; console.log('  \x1b[31m✗\x1b[0m script errors while shooting:\n      ' + [...new Set(problems)].join('\n      ')); }
await browser.close();
console.log(`\n  finstats v${version}. Written to ${path.relative(process.cwd(), OUT) || OUT}/. Look at them before committing:`);
console.log('  invented data only, nothing cut off, the right version in the corner.');
process.exit(failed ? 1 : 0);
