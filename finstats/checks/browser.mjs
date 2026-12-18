// Every page in a real browser, at desktop and phone width: it loads, nothing errors, nothing
// overflows, nothing prints "null", every table sorts, and the main journeys work.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import { createHash } from 'node:crypto'; import os from 'node:os'; import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { BASE, check, checkAll, assert, eq, section, finish, call, ok, waitForTask, mint, bare as bareOf, kept as keptOf, everyIdIsKept, jellyfinWasAskedByItsOwnIds } from './lib.mjs';
import { mayGive } from './key-needs.mjs';
import { load } from '../harness/node.mjs';
import { ROOT } from './root.mjs';

const sql = (q) => execFileSync('sqlite3', ['-readonly', process.env.QA_DB, q], { encoding: 'utf8' }).trim();
// Since 2.5.0 every id FinStats keeps of a person, a title, a library or somebody credited carries its server (`1:…`,
// DECISIONS "Servers"), and the update leaves no other kind behind. A row a journey writes straight into the database is
// therefore written with `keptOf(id)`: one without a server is a state no install can be in, the API hands it out as it
// is, and the page then asks for `1:` + it, which is nobody (seven journeys failed on 404s from one such person).
/** An id made up here, as FinStats would keep it: its server in front, lower case and without a hyphen. `ids.rs` takes
 *  hyphens out of every id it stores or is asked about, so a row planted with one in its id can never be asked for. */
const madeUp = (id) => keptOf(id.replace(/-/g, '').toLowerCase());
const ADMIN = process.env.ADMIN_ID;
const series = sql("select id from items where type='Series' order by name limit 1"), movie = sql("select id from items where type='Movie' order by name limit 1");
const library = sql('select id from libraries order by name limit 1'), person = sql('select person_id from item_people order by person_id limit 1');
const BROWSER = process.env.QA_BROWSER || ['/usr/bin/brave-origin', '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/brave'].find((p) => fs.existsSync(p));
if (!BROWSER) { console.log('  no Chromium-family browser found; set QA_BROWSER=/path/to/browser'); process.exit(1); }

const ROUTES = ['/', '/recap?year=2025', '/activity?days=0', '/users', `/users/${ADMIN}?days=0`, `/users/${ADMIN}/timeline`, `/users/${ADMIN}/watchlist`, '/libraries', `/libraries/${library}?days=0`, `/libraries/${library}/titles`, `/items/${series}?days=0`, `/items/${movie}?days=0`,
  `/people/${person}?days=0`, '/people', '/people?kind=Director&sort=titles', '/playback?days=0', '/pipeline?days=30', '/pipeline?tab=requests', '/pipeline?tab=downloads', '/together?days=0', '/together?days=30', '/server', '/server/jobs', '/server/devices', '/server/plugins', '/server/log', '/server/log?type=AuthenticationFailed', '/events', '/security?days=0', '/settings', '/settings/access', '/settings/collection', '/settings/network', '/settings/security', '/settings/connections', '/settings/notifications', '/settings/backups', '/settings/import', '/settings/tasks', '/settings/tasks/sync_libraries', '/settings/tasks/import', '/settings/system', '/settings/appearance', '/settings/keys', '/settings/keys/new', '/settings/keys/new?template=dashboard', '/server/audit', '/server/capacity', '/server/health', '/server/health?kind=unidentified', '/server/health?dismissed=1', '/changelog', '/licenses', '/this-page-does-not-exist'];
// An id is its server's number, a colon and what Jellyfin calls it (2.5.0): the whole of it is the `:id` of a label.
const short = (r) => r.replace(/(?:[1-9]\d*:)?[0-9a-f]{32}/g, ':id');
/** Poll until `probe()` answers something truthy, and hand it back. The suite's rule, applied to a
 *  browser: wait for the thing, not for a duration. A fixed pause is either longer than it needs to
 *  be or shorter than it sometimes needs, and on a page it is usually both at once: the number that
 *  passes on a quiet machine is the number that flakes under a parallel run. `what` only names the
 *  failure. */
/** Wait until a number the page reports stops moving: a glide, a smooth scroll, a lazy load.
 *  Answers where it came to rest. */
async function settled(read, ms = 6000) {
  const end = Date.now() + ms;
  let last = NaN, still = 0;
  for (;;) {
    const now = await read();
    if (now === last) { if (++still >= 3) return now; } else { still = 0; last = now; }
    if (Date.now() > end) return now;
    await new Promise((r) => setTimeout(r, 40));
  }
}
async function until(probe, what, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    let got;
    try { got = await probe(); } catch { got = false; }   // the page may be mid-navigation
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** The address of a request (or an address) as it reads. The app writes an id into an API address percent-encoded, in a
 *  path and in a query alike (`/api/items/1%3Ac41d…`, `user_id=1%3A…`): the colon of its server (2.5.0). A check that
 *  looks for an id in an address looks in this, or it waits for a request that was made under another spelling. */
const addressOf = (r) => { const u = typeof r === 'string' ? r : r.url(); try { return decodeURIComponent(u); } catch { return u; } };
// The stage is four parts that run at the same time, each against an instance of its own
// (QA_SHARD=i/n, set by run.sh): 0 the page sweeps and the map, 1-3 the journeys in three runs of
// about a minute each, the last with light mode. Run one after the other they were 224 s, the
// longest thing in the suite, and the reason the whole gate took four minutes. A part never shares an
// instance, so a journey that writes a setting cannot disturb one running beside it. The cuts fall
// between journeys that start by opening a page of their own, never inside a run of journeys that
// build on each other. With QA_SHARD unset everything runs, in the old order.
const [PART, PARTS] = (process.env.QA_SHARD || '0/1').split('/').map(Number);
const mine = (part) => part % PARTS === PART;
let at = 1;   // which part the journeys from here on belong to
// QA_JOURNEY=<words>: only the journeys whose name holds them, to work on one (with QA_SHARD for the part it is in).
const ONLY = process.env.QA_JOURNEY || '';
// QA_JOURNEY names the journeys to run by a part of their name; several parts are told apart by `|`.
const journey = (name, fn) => (mine(at) && ONLY.split('|').some((part) => name.includes(part)) ? check(name, fn) : undefined);

// Every part's instance starts with a few titles on the administrator's watchlist, so its page is swept with something on
// it (a film, a show, a title the library does not have) in both themes and at both widths. The journeys below add
// titles of their own and none of these.
for (const body of [{ item_id: sql("select id from items where name='Northern Static' and type='Movie'") }, { item_id: sql("select id from items where name='Low Orbit' and type='Series'") },
  { kind: 'Movie', tmdb_id: 990077, title: 'A Film Nobody Has Yet', year: 2027 }]) {
  const r = await call('/api/me/watchlist', { method: 'POST', body });
  if (r.status >= 300) { console.log(`  could not seed the watchlist: ${r.status} ${r.text}`); process.exit(1); }
}

// Library health is worked out after a library read, which no instance here makes; a look for metadata changes does the
// same once one has. Every part's instance gets its findings this way, so the pages are swept with something on them.
execFileSync('sqlite3', [process.env.QA_DB, "INSERT INTO settings(key, value) VALUES ('health_computed_at', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value"]);
{
  const r = await call('/api/tasks/sync_changes/run', { method: 'POST' });
  const t = r.status === 202 ? await waitForTask('sync_changes') : null;
  if (!t || t.state !== 'ok' || !Number(sql('select count(*) from health_findings'))) { console.log(`  could not work library health out: ${r.status} ${t && (t.error || t.message)}`); process.exit(1); }
}

const browser = await puppeteer.launch({ executablePath: BROWSER, headless: 'new', args: ['--no-first-run', '--disable-extensions', '--no-sandbox'] });
// QA_JS_COVERAGE=<dir>: which bytes of the UI's own modules ran, per module, the union over every page this part opened.
// Read by `harness/covered.mjs`; off by default, because recording it slows every page down.
const JSCOV = process.env.QA_JS_COVERAGE ? new Map() : null;
const COVERING = new Set();   // pages still recording: whatever is open when the stage ends is collected then
async function keepCoverage(page) {
  if (!JSCOV || !COVERING.delete(page)) return;
  const got = await page.coverage.stopJSCoverage().catch(() => []);
  for (const { url, text, ranges } of got) {
    const path = url.startsWith(BASE) ? new URL(url).pathname : null;
    if (!path || !path.startsWith('/assets/')) continue;
    const had = JSCOV.get(path) || { length: text.length, ranges: [] };
    had.ranges.push(...ranges.map((r) => [r.start, r.end]));
    JSCOV.set(path, had);
  }
}
async function saveCoverage() {
  if (!JSCOV) return;
  for (const page of [...COVERING]) await keepCoverage(page);
  const out = {};
  for (const [path, { length, ranges }] of JSCOV) {
    ranges.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const r of ranges) { const last = merged[merged.length - 1]; if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else merged.push([...r]); }
    out[path] = { length, ranges: merged };
  }
  fs.mkdirSync(process.env.QA_JS_COVERAGE, { recursive: true });
  fs.writeFileSync(`${process.env.QA_JS_COVERAGE}/browser-${PART}-of-${PARTS}.json`, JSON.stringify(out));
}
// The UI's scripts are bundled, so a page has no module a check could import. Where one looks at a component from the
// inside, its page is handed the checks' own build of the same UI (qa/harness): the app exactly as it ships, and beside
// it `/assets/js/qa.js`, which shares every module with it. Never the pages that are only looked at: those get what ships.
const HARNESS = path.join(ROOT, 'qa/.cache', JSCOV ? 'coverage/js' : 'harness/js');
async function withHarness(page) {
  // On a connection of its own, so that a journey may still answer requests itself (setRequestInterception).
  const cdp = await page.createCDPSession();
  cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
    const file = path.join(HARNESS, path.normalize(new URL(request.url).pathname.slice('/assets/js'.length)));
    const answer = fs.existsSync(file)
      ? cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript' }, { name: 'Cache-Control', value: 'no-store' }], body: fs.readFileSync(file).toString('base64') })
      : cdp.send('Fetch.continueRequest', { requestId });
    answer.catch(() => {});   // the page left while it was asked
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: `${BASE}/assets/js/*` }] });
  return () => cdp.detach();
}
// WebGL in software, which the suite's own browser has none of: what a real device shows of the recap's story (the 3D pack,
// the cube, the moving backdrop) runs only here. One browser, started by the first check that asks with `gl: true`.
let GL = null;
const glBrowser = () => (GL ||= puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-first-run', '--disable-extensions', '--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }));
async function open(token, width, height, lang = null, { welcomed = true, gl = false, harness = false } = {}) {
  const ctx = await (gl ? await glBrowser() : browser).createBrowserContext(); const page = await ctx.newPage(); page._ctxId = ctx.id;
  // A browser that has had the welcome; the journey for the welcome itself opens one that has not.
  if (welcomed) await page.evaluateOnNewDocument(() => { try { localStorage.setItem('finstats.welcomed', '1'); } catch { /* none */ } });
  // A language chosen in Settings → Appearance, as this browser would keep it: before the page's first script.
  if (lang) await page.evaluateOnNewDocument((l) => { try { localStorage.setItem('finstats.language', l); } catch { /* none */ } }, lang);
  // The gate is written in British English: a browser that has chosen nothing follows these, and headless Chromium
  // reports en-US whatever --lang says.
  await page.evaluateOnNewDocument(() => { Object.defineProperty(navigator, 'languages', { get: () => ['en-GB', 'en'] }); Object.defineProperty(navigator, 'language', { get: () => 'en-GB' }); });
  if (harness || JSCOV) await withHarness(page);
  if (JSCOV) {
    // Chrome reports coverage only for scripts still alive, and a full load throws the last page's away: so a
    // snapshot is taken before each one the checks make (the app's own navigation keeps its scripts).
    await page.coverage.startJSCoverage({ resetOnNavigation: false }); COVERING.add(page);
    for (const m of ['goto', 'reload']) {
      const real = page[m].bind(page);
      page[m] = async (...a) => { if (COVERING.has(page)) { await keepCoverage(page); await page.coverage.startJSCoverage({ resetOnNavigation: false }); COVERING.add(page); } return real(...a); };
    }
  }
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  const problems = [];
  page.on('pageerror', (e) => problems.push('exception: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource.*(404|401|403)/.test(m.text())) problems.push('console: ' + m.text());
    // A key the catalogue has no text for shows as the key itself, in any language.
    if (m.type() === 'warn' && /^i18n:/.test(m.text())) problems.push('console: ' + m.text());
  });
  // A picture FinStats has none of is answered 404, and that alone is no fault of the page (a title without a poster, a
  // person without a portrait). They are kept apart rather than forgotten: whose picture was asked for is `pictureFaults`'.
  const pictures = [];
  page.on('response', (r) => {
    const u = r.url();
    if (r.status() >= 500 || (r.status() >= 400 && u.includes('/api/') && !u.includes('/api/img/'))) problems.push(`${r.status()} ${u.replace(BASE, '')}`);
    else if (r.status() >= 400 && u.includes('/api/img/')) pictures.push(`${r.status()} ${addressOf(new URL(u).pathname)}`);
  });
  await page.setCookie({ name: 'finstats_session', value: token, domain: '127.0.0.1', path: '/' });
  return { page, problems, pictures, close: async () => { await keepCoverage(page); await ctx.close(); } };
}
// Chromium drops what is in flight with ERR_NETWORK_CHANGED whenever the machine's interfaces change,
// and the image stage beside this one adds and removes a container's interface on every `docker run`:
// two pages failed that way once (2026-09-29). finstats cannot cause it, so a page whose only
// problems are that is loaded again, from scratch; anything else on it still fails it. Up to six
// times, five seconds apart: the image stage starts eight containers over 20 to 30 seconds, and on
// 2026-10-31 reloads a second apart all landed inside that window.
const NETWORK_CHANGED = /ERR_NETWORK_CHANGED/;
async function visit(s, route, again = 6) {
  s.problems.length = 0; if (s.pictures) s.pictures.length = 0;
  await s.page.goto(BASE + route, { waitUntil: 'networkidle2', timeout: 30000 });
  // Painted, rather than a fixed wait for the worst case: skeletons gone, or at least something
  // real next to them. A short settle after it is still needed for charts to take their size.
  await s.page.waitForFunction(() => !document.querySelector('main .fui-skeleton') || document.querySelector('main .fui-card, main table, main .rc-hero, main .fui-empty'), { timeout: 10000 }).catch(() => {});
  await wait(200);
  if (again > 0 && s.problems.length && s.problems.every((p) => NETWORK_CHANGED.test(p))) { await wait(5000); await visit(s, route, again - 1); }
}
// What is wrong with the page as it stands. Returns a list of findings.
const audit = (page) => page.evaluate(() => {
  const out = [];
  const main = document.querySelector('main') || document.body;
  // The licence texts are other people's prose, quoted in full ("this license becomes null and
  // void"): words this page did not write, and not evidence that it printed a null.
  const quoted = main.querySelector('.lic-body');
  const text = quoted ? main.innerText.replace(quoted.innerText, '') : main.innerText;
  const junk = text.match(/(^|[\s(])(null|undefined|NaN|\[object Object\]|Invalid Date)(?=$|[\s).,])/);
  if (junk) out.push(`the page prints “${junk[2]}”: …${text.slice(Math.max(0, junk.index - 40), junk.index + 30).replace(/\s+/g, ' ')}…`);
  if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push(`the page scrolls sideways (${document.documentElement.scrollWidth} > ${window.innerWidth})`);
  const mr = main.getBoundingClientRect();
  const wide = [...main.querySelectorAll('*')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > mr.right + 2 && !e.closest('.fui-data-table__scroll, .rc-heat-scroll, .rc-people, .cast-row, .shelf, .fui-shelf__row, .fui-segmented, .rc-mark, .sr-only, .rc-years, svg, .fui-tooltip, .wm-frame'); });   // .wm-frame clips the map's drawn margin
  if (wide.length) out.push(`${wide.length} element(s) stick out of the page, e.g. .${String(wide[0].className).split(' ')[0]}`);
  for (const t of main.querySelectorAll('table')) {
    if (t.closest('.sr-only') || t.classList.contains('sr-only') || t.classList.contains('result-table') || !t.tHead || t.getClientRects().length === 0) continue;
    const dead = [...t.tHead.rows[0].cells].filter((th) => th.dataset.nosort == null && th.textContent.trim() && !th.querySelector('.fui-data-table__sort'));
    if (dead.length) out.push(`a table has columns that cannot be sorted: ${dead.map((th) => th.textContent.trim()).join(', ')}`);
  }
  if (window.innerWidth >= 1200) {
    const cut = [...main.querySelectorAll('.fui-data-table__scroll')].filter((b) => b.getClientRects().length && b.scrollWidth > b.clientWidth + 1 && !b.querySelector('table.plays, table.events, table.perm-table'));
    if (cut.length) out.push(`${cut.length} table(s) do not fit their card on a desktop, so a column is cut off: “${(cut[0].closest('.fui-card')?.querySelector('.fui-card__title, h2, h3') || {}).textContent || '?'}”`);
  }
  const unnamed = [...main.querySelectorAll('button, a[href], input, select, textarea')].filter((e) => e.getClientRects().length && !e.closest('[aria-hidden="true"]') && !(e.textContent.trim() || e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.title || (e.id && document.querySelector(`label[for="${e.id}"]`)) || e.closest('label') || e.placeholder));
  if (unnamed.length) out.push(`${unnamed.length} control(s) without an accessible name, e.g. <${unnamed[0].tagName.toLowerCase()} class="${unnamed[0].className}">`);
  // SVG's names are case-sensitive: one written the way React spells it is there and means nothing.
  const misspelt = [...document.querySelectorAll('svg, svg *')].find((e) => ['tabIndex', 'className', 'strokeWidth', 'strokeLinecap', 'strokeLinejoin', 'strokeDasharray', 'strokeDashoffset', 'fillOpacity', 'fillRule', 'clipPath', 'stopColor', 'stopOpacity', 'textAnchor', 'fontSize', 'fontWeight', 'dominantBaseline', 'xlinkHref'].some((a) => e.hasAttribute(a)));
  if (misspelt) out.push(`an SVG attribute under a name SVG does not have: ${misspelt.outerHTML.slice(0, 140)}`);
  const noAlt = [...main.querySelectorAll('img')].filter((i) => !i.hasAttribute('alt'));
  if (noAlt.length) out.push(`${noAlt.length} image(s) without an alt attribute`);
  if (!document.title || document.title === 'undefined') out.push('the tab has no title');
  // finui's button replaced these (2.2.0); one left over is a caller that did not move.
  const oldButton = document.querySelector('.btn, .icon-btn');
  if (oldButton) out.push(`an old button class is still drawn: <${oldButton.tagName.toLowerCase()} class="${oldButton.className}">`);
  if (main.querySelector('.fui-skeleton') && !main.querySelector('.fui-card, table, .rc-hero, .fui-empty')) out.push('still showing only skeletons');
  return out;
});

// The Patch notes are answered and drawn a chunk at a time since 2.5.0 (DECISIONS "Changelog" 11 to 15): the two newest
// releases at once, the rest as the reader comes near it or goes to it. So what a journey says of every release, it
// says after reading the page to its end (`readAll`), and what it says of one far down, after going to it.
const REL = '.cl-release';
/** The versions drawn, top to bottom (`q`: Simple mode's releases, which carry theirs as an id). */
const drawnOf = (p, q = REL) => p.$$eval(q, (e) => e.map((x) => x.dataset.version || x.id.slice(1)));
const topOf = (p, v) => p.$eval(`${REL}[data-version="${v}"]`, (e) => Math.round(e.getBoundingClientRect().top));
/** Every query the page sends /api/changelog from here on ('' is the first answer). `stop()` ends the listening. */
const asked = (p) => {
  const urls = [], on = (r) => { const u = new URL(r.url()); if (u.pathname === '/api/changelog') urls.push(u.search); };
  p.on('request', on); urls.stop = () => p.off('request', on);
  return urls;
};
/** Read the page down, most of a screen at a time, until every release there is has been drawn. Answers the versions. */
const readAll = async (p, q = REL) => {
  const order = (await call('/api/changelog')).json.versions.map((v) => v.version);
  await until(async () => { await p.evaluate(() => scrollBy(0, innerHeight * 0.8)); return (await drawnOf(p, q)).length >= order.length; }, 'every release to be drawn', 30000);
  return order;
};
const seriesOf = (order) => [...new Set(order.map((v) => v.split('.').slice(0, 2).join('.')))];

/** Every id the database keeps anybody or anything under that a page may show a picture of: titles with the shows and
 *  seasons they belong to, people, libraries, whoever is credited, and whatever the history names. */
const heldIds = () => new Set(sql(`select id from items union select series_id from items union select season_id from items union select id from users union select id from libraries
  union select person_id from item_people union select item_id from playbacks union select series_id from playbacks union select user_id from playbacks
  union select item_id from watchlist union select item_id from requests union select item_id from upcoming`).split('\n').filter(Boolean));
/** The pictures the page asked for and was refused that it should never have asked for. No picture of a title or a person
 *  FinStats has is nothing wrong; a picture asked for under an id that is not one FinStats keeps (`1:` and 32 hex digits:
 *  the old form of one is answered 404 too), or that is in no table, is a page building an address out of something that
 *  is not an id it was given. Until 2.5.0's QA every 4xx under /api/img/ was passed over, whatever it was asked for. */
const pictureFaults = (s, held) => [...new Set(s.pictures)].map((line) => {
  const [, status, kind, id] = /^(\d+) \/api\/img\/([^/]+)\/(.*)$/.exec(line) || [];
  if (kind !== 'item' && kind !== 'user') return null;   // a poster from Sonarr or Radarr is named by their numbers
  if (!/^[1-9]\d*:[0-9a-f]{32}$/.test(id)) return `a picture was asked for under “${id}”, which is no id FinStats keeps (${status} ${kind})`;
  return held.has(id) ? null : `a picture was asked for of ${id}, which is in no table (${status} ${kind})`;
}).filter(Boolean);
// Auditing a page writes nothing and needs nothing from the page before it, so these run several
// at a time, each worker in its own browser context. Printed in order once they are all in.
const WORKERS = Number(process.env.QA_BROWSER_WORKERS || 5);
async function sweep(label, token, w, h, routes, lang = null, { simple = false } = {}) {
  section(label);
  const held = heldIds();
  const pool = await Promise.all(Array.from({ length: Math.min(WORKERS, routes.length) }, async () => {
    const s = await open(token, w, h, lang);
    if (simple) await s.page.evaluateOnNewDocument(() => { try { localStorage.setItem('finstats.layout', 'simple'); } catch { /* none */ } });
    return s;
  }));
  await checkAll(routes.map((route) => ({
    name: short(route),
    fn: async (i) => {
      const s = pool[i]; await visit(s, route); const found = [...s.problems, ...(await audit(s.page)), ...pictureFaults(s, held)];
      if (lang) { const said = await s.page.evaluate(() => document.documentElement.lang); if (said !== lang) found.push(`<html lang="${said}">, not ${lang}`); }
      assert(!found.length, found.join('\n'));
    },
  })), pool.length);
  await Promise.all(pool.map((s) => s.close()));
}
if (mine(0)) {
await sweep('Every page, desktop 1440', process.env.ADMIN_TOKEN, 1440, 900, ROUTES);
await sweep('Every page, phone 390', process.env.ADMIN_TOKEN, 390, 800, ROUTES);
// Every word a page draws comes from the catalogue: read in Bokmål and in Nynorsk, no page asks for a key it lacks.
await sweep('Every page in Bokmål', process.env.ADMIN_TOKEN, 1440, 900, ROUTES, 'nb-NO');
await sweep('Every page in Nynorsk, phone 390', process.env.ADMIN_TOKEN, 390, 800, ROUTES, 'nn-NO');
// Two of the languages nobody here checks, for what they do to the layout: German's long compounds on a phone, and
// Japanese, whose letters come from the device's fonts.
await sweep('Every page in German, phone 390', process.env.ADMIN_TOKEN, 390, 800, ROUTES, 'de-DE');
await sweep('Every page in Japanese', process.env.ADMIN_TOKEN, 1440, 900, ROUTES, 'ja-JP');
// Every route of the app's own table (`ui/src/app.tsx`, and Simple mode's), under the addresses the
// sweeps above never open: with nothing after it, with a query that means nothing, closed with a slash. A page is swept
// above under the address the menu gives it (`/activity?days=0`), and that is how a router that called itself for ever
// on every route without an id (2.5.0, while ids learnt to carry their server: it rewrote `/` to `/`, "Maximum call stack
// size exceeded") could have passed: so here each route is opened bare and with a query, the routes a signed-in person
// is sent on from (`/login`, `/setup`) among them. A page error or an error in the console fails the address, as above.
{
  const tableOf = (file) => [...fs.readFileSync(path.join(ROOT, 'ui/src', file), 'utf8').matchAll(/^route\('([^']+)'/gm)].map((m) => m[1]).filter((r) => r !== '*');
  const WHOSE = { users: ADMIN, libraries: library, items: series, people: person };
  const filled = (pattern) => {
    const route = pattern.replace(/^\/(\w+)\/:id/, (_, kind) => `/${kind}/${WHOSE[kind]}`).replace('/server/:section', '/server/jobs').replace('/settings/:section/:task', '/settings/tasks/backup').replace('/settings/:section', '/settings/system');
    assert(!/\/:[a-z_]/.test(route), `the route table has a route this sweep cannot fill in: ${pattern}`);
    return route;
  };
  for (const [label, file, simple] of [['Every route of the app, bare and with a query', 'app.tsx', false], ['Every route of Simple mode, bare and with a query', 'simple/app.tsx', true]]) {
    const table = tableOf(file).map(filled);
    if (table.length < 12 || !table.includes('/') || !table.some((r) => r.startsWith('/users/1:'))) { console.log(`  the route table of ${file} could not be read: ${table.join(' ')}`); process.exit(1); }
    const routes = [...new Set([
      ...table.filter((r) => simple || !ROUTES.includes(r)),   // bare, unless the sweeps above open exactly that
      ...table.map((r) => `${r}?x=1`),
      '/settings/', `/users/${ADMIN}/`, '/changelog/?x=1', '/this-page-does-not-exist?x=1', '/this/page/does/not/exist/',
    ])];
    await sweep(label, process.env.ADMIN_TOKEN, 1440, 900, routes, null, { simple });
  }
}
{
  section('Choosing a language');
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  await check('Settings → Appearance → Language reads the page again in the language chosen, and the server answers in it', async () => {
    await visit(s, '/settings/appearance');
    eq(await s.page.evaluate(() => document.documentElement.lang), 'en-GB', 'the gate’s browser is British');
    const select = await s.page.$('#f-language, select[name="language"], [data-setting="language"] select');
    assert(select, 'no Language control on Settings → Appearance');
    await Promise.all([s.page.waitForNavigation({ waitUntil: 'networkidle2' }), select.select('nn-NO')]);
    await s.page.waitForSelector('nav a[href="/"]');
    eq(await s.page.evaluate(() => document.documentElement.lang), 'nn-NO');
    const menu = await s.page.$$eval('nav a[href]', (a) => a.map((x) => x.textContent.trim()));
    assert(menu.some((x) => /Oversikt/.test(x)) && menu.some((x) => /Innstillingar/.test(x)), `the menu is not in Nynorsk: ${menu.join(', ')}`);
    // The Patch notes are in it too, whichever release is the newest: the kinds are the page's own words, from its
    // catalogue, and the notes are the server's, told in the language the page asks in.
    await visit(s, '/changelog');
    await s.page.waitForSelector('.cl-release .cl-items li');
    const [theirs, ours] = await Promise.all(['nn-NO', 'en-GB'].map(async (tag) => Object.values((await (await fetch(`${BASE}/assets/i18n/${tag}.json`)).json()).changelog_text.kind)));
    const kinds = await s.page.$$eval('.cl-kind', (e) => [...new Set(e.map((x) => x.textContent.trim()))]);
    assert(kinds.length && kinds.every((k) => theirs.includes(k)) && !kinds.some((k) => ours.includes(k)), `the Patch notes do not name their kinds in Nynorsk: ${kinds.join(', ')}`);
    const [nn, gb] = await Promise.all(['nn-NO', 'en-GB'].map(async (tag) => (await call('/api/changelog', { headers: { 'Accept-Language': tag } })).json.releases[0]));
    const plain = (text) => text.replace(/[*`]/g, '').replace(/\s+/g, ' ').trim();
    const told = (r) => r.groups.flatMap((g) => g.items).map(plain);
    const differ = told(nn).filter((note, i) => note !== told(gb)[i]).length;
    assert(differ * 2 > told(nn).length, `${differ} of the ${told(nn).length} notes of ${nn.version} read otherwise in Nynorsk than in English: too few to tell the two by`);
    eq((await s.page.$$eval(`.cl-release[data-version="${nn.version}"] .cl-text`, (e) => e.map((x) => x.textContent))).map(plain), told(nn), 'the Patch notes are not the ones the server tells in Nynorsk');
    await Promise.all([s.page.waitForNavigation({ waitUntil: 'networkidle2' }), s.page.evaluate(() => { localStorage.removeItem('finstats.language'); location.reload(); })]);
    eq(await s.page.evaluate(() => document.documentElement.lang), 'en-GB', 'following the browser again');
  });
  await s.close();
}

await sweep('A user without permissions', process.env.USER_TOKEN, 1440, 900,
  ['/', '/recap?year=2025', '/activity?days=0', `/users/${process.env.USER_ID}?days=0`, `/users/${process.env.USER_ID}/timeline`, `/users/${process.env.USER_ID}/watchlist`, '/libraries', `/items/${series}?days=0`, '/pipeline?days=30', '/pipeline?tab=requests', '/changelog']);
{
  const s = await open(process.env.USER_TOKEN, 1440, 900);
  await visit(s, '/');
  await check('the menu offers only what they may open', async () => {
    const links = await s.page.$$eval('nav a[href]', (a) => a.map((x) => x.getAttribute('href')));
    for (const hidden of ['/users', '/server', '/events', '/security']) assert(!links.includes(hidden), `${hidden} is in the menu`);
    assert(links.includes('/settings'), 'Settings is for everyone signed in now: their own API keys fui-badge--live there');
  });
  await check('opening a page they may not see says so instead of breaking', async () => {
    for (const route of ['/settings/access', '/server', '/users']) { await visit(s, route); const t = await s.page.evaluate(() => document.querySelector('main').innerText); assert(t.trim().length > 10 && !/\bnull\b|undefined/.test(t), `${route} is blank or broken`); assert(!s.problems.some((p) => p.startsWith('exception')), s.problems.join('\n')); }
  });
  await s.close();
}

section('The Security map');
{
  // The map lagged on fast and slow machines alike (2.0.4). Measured: a "playing now" pulse animated inside the SVG
  // made the browser record the whole world again 120 times a second while nobody touched it; every step of a drag or
  // a zoom rewrote the viewBox, so all 445 kB of coastline was rasterised again each frame (half a core in Chrome);
  // and every step rebuilt every dot, which alone held a slow CPU at 100 %. These hold the fix, and what it must keep.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
  const paints = async (act) => {
    await page.tracing.start({ categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'] });
    await act();
    const trace = JSON.parse(Buffer.from(await page.tracing.stop()).toString('utf8')).traceEvents;
    return trace.filter((e) => e.name === 'Paint').length;
  };
  // What the frame shows (the SVG itself is drawn with a margin around it).
  const vb = () => page.$eval('.wm-frame', (e) => (e.dataset.view || e.querySelector('.wm-svg').getAttribute('viewBox')).split(' ').map(Number));
  const settle = () => wait(450);
  const frame = async () => page.$eval('.wm-frame', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  // Where a point of the world is on the screen, from what the map says it shows.
  const screenOf = (v, f, m) => [f.x + (m[0] - v[0]) / v[2] * f.w, f.y + (m[1] - v[1]) / v[3] * f.h];
  const mapOf = (v, f, px) => [v[0] + (px[0] - f.x) / f.w * v[2], v[1] + (px[1] - f.y) / f.h * v[3]];
  try {
    await visit(s, '/security?days=0'); await page.waitForSelector('.wm-dot', { timeout: 10000 });
    await page.$eval('.wm-frame', (e) => e.scrollIntoView({ block: 'center' })); await settle();
    await check('the map: nothing is painted while nobody touches it, with somebody playing now', async () => {
      assert(await page.$('.wm-pulse'), 'the seed has nobody playing now: nothing to hold');
      const n = await paints(() => wait(1500));
      assert(n <= 2, `${n} paints in 1.5 s of standing still`);
    });
    await check('the map: a drag moves the drawn map instead of drawing it again at every step, and ends where it was let go', async () => {
      const f = await frame(), before = await vb();
      const at = [f.x + f.w / 2, f.y + f.h / 2], m = mapOf(before, f, at);
      const n = await paints(async () => {
        await page.mouse.move(...at); await page.mouse.down();
        for (let i = 1; i <= 30; i++) { await page.mouse.move(at[0] - i * 6, at[1] - i * 3); await wait(16); }
        await page.mouse.up(); await settle();
      });
      assert(n <= 6, `${n} paints for one drag of 30 steps`);
      const after = await vb(), where = screenOf(after, f, m);
      assert(Math.hypot(where[0] - (at[0] - 180), where[1] - (at[1] - 90)) < 3, `the point that was grabbed is at ${where.map(Math.round)}, the pointer at ${[at[0] - 180, at[1] - 90]}`);
    });
    await check('the map: Ctrl+wheel zooms toward the pointer and keeps what is under it there', async () => {
      const f = await frame(), before = await vb();
      const at = [f.x + f.w * 0.3, f.y + f.h * 0.6], m = mapOf(before, f, at);
      await page.mouse.move(...at); await page.keyboard.down('Control');
      const n = await paints(async () => { for (let i = 0; i < 3; i++) { await page.mouse.wheel({ deltaY: -100 }); await wait(30); } await settle(); });
      await page.keyboard.up('Control');
      const after = await vb();
      assert(after[2] < before[2] * 0.6, `zoomed from ${before[2]} to ${after[2]} units wide`);
      const where = screenOf(after, f, m);
      assert(Math.hypot(where[0] - at[0], where[1] - at[1]) < 3, `the point under the pointer moved to ${where.map(Math.round)} from ${at.map(Math.round)}`);
      assert(n <= 6, `${n} paints for three wheel notches`);
    });
    await check('the map: the buttons and the keys still zoom and move it, and a dot still opens its place', async () => {
      await page.click('.wm-btn[aria-label="Show every dot"]'); await settle();
      const fitted = await vb();
      await page.click('.wm-btn[aria-label="Zoom in"]'); await settle();
      assert((await vb())[2] < fitted[2], 'Zoom in did not');
      await page.click('.wm-btn[aria-label="Zoom out"]'); await settle();
      await page.$eval('.wm-svg', (e) => e.focus()); const x0 = (await vb())[0];
      await page.keyboard.press('ArrowRight'); await settle();
      assert((await vb())[0] > x0, 'the right arrow did not move the map');
      await page.click('.wm-btn[aria-label="Show every dot"]'); await settle();
      const single = await page.$$eval('.wm-dot', (ds) => ds.findIndex((d) => !d.querySelector('.wm-count')));
      assert(single >= 0, 'no single dot to click');
      // By its place, not by the element: dots lie over each other, and Puppeteer 26 refuses one with another on top.
      const dot = await (await page.$$('.wm-dot'))[single].boundingBox();
      await page.mouse.click(dot.x + dot.width / 2, dot.y + dot.height / 2);
      await until(() => page.$('.picked-head'), 'the place to open beside the map');
    });
  } finally { await s.close(); }

  // Tooltips on the map (2.0.4), in Chromium and in Gecko, where the owner saw them: with somebody playing at home, the
  // live dot's tooltip landed up to 270 px away in Firefox (its box was measured with the animated pulse inside it), and
  // which tooltip showed depended on which of two overlapping dots won the hover, so a pixel flipped it.
  const tipsIn = async (browserName, launch) => {
    const b = await launch();
    try {
      const page = await b.newPage();
      await page.evaluateOnNewDocument(() => { try { localStorage.setItem('finstats.welcomed', '1'); } catch { /* none */ } });
      await page.evaluateOnNewDocument(() => {
        const real = window.fetch;
        window.fetch = async (input, init) => {
          const res = await real(input, init);
          const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
          if (url.pathname !== '/api/security' || !res.ok) return res;
          const j = await res.clone().json();
          const home = j.places.find((p) => p.home);
          j.now_playing = [{ user_id: 'u', user_name: 'alice', place: home.label, home: true, latitude: home.latitude, longitude: home.longitude, item_name: 'Big Buck Bunny', device_name: 'Firefox' }];
          return new Response(JSON.stringify(j), { status: 200, headers: { 'Content-Type': 'application/json' } });
        };
      });
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(BASE + '/login');
      await page.setCookie({ name: 'finstats_session', value: process.env.ADMIN_TOKEN, domain: '127.0.0.1', path: '/' });
      await page.goto(BASE + '/security?days=0', { waitUntil: 'networkidle2' });
      await page.waitForSelector('.wm-live', { timeout: 20000 });
      await page.$eval('.wm-frame', (e) => e.scrollIntoView({ block: 'center' })); await wait(800);
      const dots = await page.$$eval('.wm-dot', (ds) => ds.map((d) => { const r = d.querySelector('.wm-mark').getBoundingClientRect(); return { cls: d.getAttribute('class'), x: r.x + r.width / 2, y: r.y + r.height / 2, r: r.width / 2 }; }));
      const live = dots.find((d) => /wm-live/.test(d.cls)), home = dots.find((d) => /wm-home/.test(d.cls));
      const tipAt = async (x, y, pause) => {
        await page.mouse.move(5, 5); await wait(pause);
        await page.mouse.move(x, y, { steps: 3 }); await wait(pause);
        return page.evaluate(() => { const t = document.querySelector('.fui-tooltip'); if (!t || t.hidden) return null; const r = t.getBoundingClientRect(); return { text: t.textContent, cx: r.x + r.width / 2, bottom: r.bottom }; });
      };
      for (const pause of [40, 170, 330, 610]) {   // different moments of the pulse
        const t = await tipAt(live.x, live.y, pause);
        assert(t, `${browserName}: no tooltip over the live dot`);
        assert(/playing now/.test(t.text) && /Home · /.test(t.text), `${browserName}: over the live dot at home, both are named: ${t.text}`);
        assert(Math.abs(t.cx - live.x) < 14 && live.y - t.bottom > 0 && live.y - t.bottom < 45, `${browserName}: the tooltip is ${Math.round(t.cx - live.x)} px across and ${Math.round(live.y - t.bottom)} px above the dot`);
      }
      // A point only the home dot covers: the home dot alone, whatever lies beside it.
      const only = [[-0.8, 0], [0.8, 0], [0, -0.8], [0, 0.8]].map(([dx, dy]) => [home.x + dx * home.r, home.y + dy * home.r])
        .find(([x, y]) => dots.every((d) => d === home || Math.hypot(d.x - x, d.y - y) > d.r + 2));
      assert(only, `${browserName}: no part of the home dot is its own`);
      const t = await tipAt(only[0], only[1], 120);
      assert(t && /Home · /.test(t.text) && !/playing now/.test(t.text), `${browserName}: on the home dot's own ring: ${t && t.text}`);
      const again = await tipAt(only[0], only[1], 300);
      eq(again && again.text, t.text, `${browserName}: the same spot, the same tooltip`);
      // A scroll hides every tooltip (the plain wheel scrolls the page over the map): moving on within the same dot
      // afterwards must bring it back, above where the dot now is. It stayed away until the pointer left the dot.
      await page.mouse.move(live.x, live.y); await wait(150);
      await page.mouse.wheel({ deltaY: 60 }); await wait(400);
      const moved = await page.$eval('.wm-live .wm-mark', (m) => { const r = m.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
      await page.mouse.move(moved[0] + 1, moved[1]); await wait(200);
      const back = await page.evaluate(() => { const t = document.querySelector('.fui-tooltip'); if (!t || t.hidden) return null; const r = t.getBoundingClientRect(); return { text: t.textContent, cx: r.x + r.width / 2, bottom: r.bottom }; });
      assert(back && /playing now/.test(back.text), `${browserName}: after a scroll, moving on the live dot showed ${back && back.text}`);
      assert(Math.abs(back.cx - moved[0]) < 14 && moved[1] - back.bottom > 0 && moved[1] - back.bottom < 45, `${browserName}: after a scroll the tooltip is ${Math.round(back.cx - moved[0])} px across and ${Math.round(moved[1] - back.bottom)} px above the dot`);
      if (browserName === 'Chromium') {
        // A tap on a touch screen: no pointer moves over the dot first, and the tooltip must still say what is there.
        await page.mouse.move(2, 2); await page.mouse.wheel({ deltaY: -60 });
        await until(() => page.evaluate(() => !document.querySelector('.fui-tooltip:not([hidden])')), 'a scroll to hide the tooltip');
        await page.setViewport({ width: 1440, height: 900, hasTouch: true });   // reloads the page
        await page.waitForSelector('.wm-live', { timeout: 20000 });
        await page.$eval('.wm-frame', (e) => e.scrollIntoView({ block: 'center' })); await wait(800);
        const d = await page.$eval('.wm-live .wm-mark', (m) => { const r = m.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
        await page.touchscreen.tap(d[0], d[1]); await wait(200);
        const tapped = await page.evaluate(() => { const t = document.querySelector('.fui-tooltip'); return t && !t.hidden ? t.textContent : null; });
        assert(tapped && /playing now/.test(tapped), `a tap on the live dot said: ${tapped}`);
      }
    } finally { await b.close(); }
  };
  await check('the map: every dot under the pointer is in one tooltip, above the dot, the same every time (Chromium)', () =>
    tipsIn('Chromium', () => puppeteer.launch({ executablePath: BROWSER, headless: 'new', args: ['--no-sandbox'] })));
  if (fs.existsSync('/usr/bin/zen-browser') || process.env.QA_GECKO)
    await check('the map: every dot under the pointer is in one tooltip, above the dot, the same every time (Gecko)', () =>
      tipsIn('Gecko', () => puppeteer.launch({ browser: 'firefox', executablePath: process.env.QA_GECKO || '/usr/bin/zen-browser', headless: true })));
}

}

if ([1, 2, 3].some(mine)) section('Journeys');
await journey('Esc closes the dialog on top and only that one', async () => {
  // 2.0.3: every open dialog listened for Esc, so the search palette opened over a play's details closed both.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900, null, { harness: true });
  try {
    await visit(s, '/settings/system');
    await s.page.evaluate(async () => {
      const { h, openDialog, Modal } = await import('/assets/js/qa.js');
      openDialog((d) => h(Modal, { ...d, title: 'Below' }, 'below'));
      openDialog((d) => h(Modal, { ...d, title: 'On top' }, 'on top'));
    });
    const titles = () => s.page.$$eval('.fui-modal__overlay:not(.is-closing) .fui-modal__title', (e) => e.map((x) => x.textContent));
    await until(async () => (await titles()).length === 2, 'both dialogs');
    await wait(100);   // each takes the keyboard as it opens, a frame after it is drawn
    await s.page.keyboard.press('Escape'); await wait(300);
    const left = await titles();
    eq(left, ['Below']);
  } finally { await s.close(); }
});
/** Somebody nobody has welcomed yet, signed in: a person and a session of their own, so no other journey meets the welcome.
 *  Jellyfin has them too: FinStats signs out whoever its next read of Jellyfin's users does not find. */
async function newcomer() {
  // Letters alone, so that a list of people is in the same order however it is sorted.
  const name = `newcomer-${createHash('md5').update(`${Date.now()}${Math.random()}`).digest('hex').slice(0, 10).replace(/\d/g, (d) => 'ghijklmnop'[d])}`, theirs = createHash('md5').update(`u${name}`).digest('hex');
  const id = keptOf(theirs), token = `qa-new-${theirs}`, now = Math.floor(Date.now() / 1000);
  eq((await fetch(`http://127.0.0.1:${process.env.QA_JF_PORT || 8192}/qa/newcomer?name=${name}`)).status, 200, 'the pretend Jellyfin takes them in');
  const hash = createHash('sha256').update(token).digest('hex');
  execFileSync('sqlite3', [process.env.QA_DB, `INSERT INTO users(id, name, is_admin, updated_at) VALUES ('${id}', '${name}', 0, ${now});
    INSERT INTO sessions(token_hash, user_id, user_name, is_admin, created_at, expires_at) VALUES ('${hash}', '${id}', '${name}', 0, ${now}, ${now + 86400});
    INSERT INTO user_permissions(user_id, permissions, updated_at) VALUES ('${id}', '["see_everyone"]', ${now});`]); // so Activity has plays to show
  return { id, token };
}
await journey('the welcome: a person’s first visit asks first and then goes where it was asked to; Skip keeps the defaults; once a person, not a browser; the console brings it back', async () => {
  const who = await newcomer();
  const s = await open(who.token, 1440, 900, null, { welcomed: false }); const { page } = s;
  try {
    await s.page.goto(BASE + '/activity?days=0', { waitUntil: 'networkidle2' });
    await until(() => page.$('#w-language'), 'the welcome before anything else');
    eq(await page.evaluate(() => location.pathname + location.search), '/welcome?next=%2Factivity%3Fdays%3D0');
    eq(await page.$eval('#w-language', (e) => e.value), 'en-GB', 'the language does not start on the one the page reads in');
    eq(await page.$$eval('.wizard-step', (e) => e.length), 4, 'a welcome after sign-in has setup’s steps');
    await page.evaluate(() => localStorage.setItem('finstats.theme', 'light'));
    await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle2' }), page.$eval('.welcome-skip button', (b) => b.click())]);
    eq(await page.evaluate(() => location.pathname + location.search), '/activity?days=0', 'Skip did not go where the visit was asked to');
    eq(await page.evaluate(() => ['finstats.language', 'finstats.dateFormat', 'finstats.timeFormat', 'finstats.theme', 'finstats.layout'].map((k) => localStorage.getItem(k))),
      ['en-GB', 'dd/mm/yyyy', 'HH:mm', null, null], 'Skip did not keep British English, 31/01/2026, 13:05, the device’s colours and FinStats');
    eq(String(execFileSync('sqlite3', [process.env.QA_DB, `SELECT COUNT(*) FROM welcomed WHERE user_id = '${who.id}'`])).trim(), '1', 'the database does not say the person was welcomed');
    await page.waitForSelector('td');
    assert(/(?<!\d)\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}\b/.test(await page.$$eval('td', (e) => e.map((x) => x.textContent).join(' '))), 'a play’s time is not written 31/01/2026 13:05 after Skip');
    await visit(s, '/');
    eq(await page.evaluate(() => location.pathname), '/', 'welcomed, and asked again');
    // Another browser (nothing in its storage) is the same person: not asked again.
    const other = await open(who.token, 1440, 900, null, { welcomed: false });
    try {
      await other.page.goto(BASE + '/activity?days=0', { waitUntil: 'networkidle2' });
      eq(await other.page.evaluate(() => location.pathname), '/activity', 'welcomed in one browser, and asked again in another');
    } finally { await other.close(); }
    await page.evaluate(() => window.finstatsWelcome());
    await until(() => page.$('#w-language'), 'finstatsWelcome() in the console to bring it back');
    eq(await page.evaluate(() => location.search), '?next=%2F');
  } finally { await s.close(); }
});
await journey('the welcome never sends anybody to another site, however `next` is spelt', async () => {
  // A browser reads `\` as `/` and drops a tab, so `/\host` and `/<tab>/host` passed a check of the first two characters
  // and led off FinStats, straight after a real sign-in.
  // URL normalisation makes `//host` of a path too: `/.//host`, `/a/..//host`, `/%2e//host`, `/./\\host` (2.3.1).
  for (const next of ['/\\evil.example', '/\t/evil.example', '//evil.example', 'https://evil.example/', '/.//evil.example', '/a/..//evil.example', '/%2e//evil.example', '/./\\evil.example']) {
    const who = await newcomer();
    const s = await open(who.token, 1440, 900, null, { welcomed: false }); const { page } = s;
    try {
      await page.goto(`${BASE}/welcome?next=${encodeURIComponent(next)}`, { waitUntil: 'networkidle2' });
      await until(() => page.$('.welcome-skip button'), 'the welcome');
      await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }).catch(() => null), page.$eval('.welcome-skip button', (b) => b.click())]);
      eq(await page.evaluate(() => location.origin), new URL(BASE).origin, `next=${JSON.stringify(next)} left FinStats`);
    } finally { await s.close(); }
  }
});
await journey('finstats wears FinMotion: its springs are on every page at FinUI’s pace, and still with reduced motion', async () => {
  for (const reduced of [false, true]) {
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
      await visit(s, '/');
      const got = await page.evaluate(() => { const r = getComputedStyle(document.documentElement); return { pace: r.getPropertyValue('--fm-pace').trim(), settle: r.getPropertyValue('--spring-settle-dur').trim() }; });
      eq(got, reduced ? { pace: '0', settle: '0s' } : { pace: '1', settle: '0.708s' }, reduced ? 'a spring moves under reduced motion' : 'FinMotion is not worn');
    } finally { await s.close(); }
  }
});
// What was h()'s rule in FinUI until 2.5.0, and is lib/guard.ts' now: React writes an address as it is given, so a page that
// passes one on (a link into Jellyfin, a project's homepage) would make a javascript: link of it.
await journey('an address reaches the page only when it is http(s) or relative, however it is written, and a frame never gets markup', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900, null, { harness: true });
  try {
    await visit(s, '/settings/system');
    const wrong = await s.page.evaluate(async () => {
      const { h, render } = await import('/assets/js/qa.js');
      const NAMES = { href: 'a', src: 'img', action: 'form', formAction: 'button', formaction: 'button', poster: 'video', xlinkHref: 'a', 'xlink:href': 'a' }, out = [];
      // The element as an HTML one and as an SVG one, the address as the attribute or as the property: what a browser would follow.
      const said = (props, name) => [[NAMES[name] || 'iframe', false], ['a', true]].map(([tag, svg]) => {
        const shown = render(svg ? h('svg', { key: 1 }, h(tag, props)) : h(tag, props)), el = svg ? shown.el.firstElementChild : shown.el;
        const attribute = { xlinkHref: 'xlink:href', formAction: 'formaction', srcDoc: 'srcdoc' }[name] || name;
        const value = el.getAttribute(attribute) ?? el.getAttribute(name) ?? (name === 'srcDoc' ? el.srcdoc : null) ?? ''; shown.remove(); return value;
      });
      const held = (name, given, want) => { for (const got of said({ [name]: given }, name)) if (got !== want) out.push(`${name}=${JSON.stringify(given)} became ${JSON.stringify(got)}`); };
      for (const good of ['/items/abc', 'https://finstats.no/', 'http://192.168.1.10:8096/web/', '#season-1', '?page=2', 'relative/path', '//cdn.example/x.png', '']) held('href', good, good);
      const pic = 'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E';
      for (const name of ['src', 'poster']) held(name, pic, pic);
      held('src', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=');
      for (const name of Object.keys(NAMES)) for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)', '\u0001javascript:x', 'data:text/html,<b>x</b>', 'vbscript:x', 'blob:https://x/y']) held(name, bad, '');
      for (const name of ['href', 'action', 'formAction', 'formaction', 'xlinkHref', 'xlink:href']) held(name, pic, '');   // a link or a form never takes a picture
      for (const name of ['srcDoc', 'srcdoc']) held(name, '<p>hi</p>', '');
      // And drawn again with another address, as a page does when its data changes.
      const link = render(h('a', { href: '/items/1' }, 'x')); link.render(h('a', { href: 'javascript:alert(1)' }, 'x'));
      if (link.el.hasAttribute('href')) out.push(`a link that was good, given a bad address, is ${link.el.getAttribute('href')}`);
      return out;
    });
    eq(wrong, []);
  } finally { await s.close(); }
});
// Preact writes `tabIndex` in SVG as it is spelt, where names are case-sensitive: the map stood outside the keyboard's way.
await journey('the map, its dots and every chart are reached with Tab, and read with the arrows', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
  const tip = () => page.evaluate(() => { const t = document.querySelector('.fui-tooltip:not([hidden])'); return t ? t.textContent.trim() : ''; });
  /** Tab from just before `sel` until it has the focus. */
  const reach = async (sel, most = 12) => {
    await (await until(() => page.$(sel), sel)).evaluate((e) => { e.scrollIntoView({ block: 'center' }); const b = document.createElement('button'); b.id = 'qa-before'; (e.closest('.fui-card, .wm, .chart') || e).before(b); b.focus(); });
    let at = 0;
    for (; at < most && !(await page.evaluate((q) => document.activeElement.matches(q), sel)); at++) await page.keyboard.press('Tab');
    await page.evaluate(() => document.querySelector('#qa-before').remove());
    assert(at < most, `${sel}: not reached with ${most} Tabs`);
    // The scroll to it may still be under way, and one that ends after the arrow takes the tooltip with it.
    await page.evaluate(() => new Promise((done) => { let last = -1, still = 0; const look = () => { const y = document.scrollingElement.scrollTop; still = y === last ? still + 1 : 0; last = y; if (still >= 8) done(); else requestAnimationFrame(look); }; look(); }));
  };
  try {
    await visit(s, '/?days=0');
    // Tab scrolls to what it reaches, and a scroll hides every tooltip: the first arrow brings it.
    await reach('.chart-card .chart:not(.heat)'); await page.keyboard.press('ArrowLeft'); await until(tip, 'the chart to say what it is on');
    const was = await tip(); await page.keyboard.press('ArrowLeft'); await until(async () => { const now = await tip(); return now && now !== was; }, 'the arrow to move along the chart');
    await reach('.chart.heat'); await page.keyboard.press('ArrowRight'); await until(tip, 'the heatmap to say what it is on');
    const cell = await tip(); await page.keyboard.press('ArrowRight'); await until(async () => { const now = await tip(); return now && now !== cell; }, 'the arrow to move over the heatmap');
    await visit(s, `/users/${ADMIN}?days=0`);
    await until(() => page.evaluate(() => { const b = [...document.querySelectorAll('#content [role=radio]')].find((x) => x.textContent.trim() === 'Radar'); b?.click(); return !!b; }), 'the genres’ other look');
    await reach('.chart.radar');
    await visit(s, '/recap?year=2025');
    await reach('.rc-heat', 30);
    await visit(s, '/security?days=0');
    await page.waitForSelector('.wm-dot');
    await reach('svg.wm-svg', 30);
    await reach('g.wm-dot', 40);
    await page.keyboard.press('Enter'); await until(() => page.$('.picked-head'), 'the place to open beside the map');
    assert(!s.problems.length, s.problems.join('\n'));
  } finally { await s.close(); }
});
await journey('FinMotion moves FinUI as the hand does: a knob stretches across, a tab’s underline inches, a refused field shakes its head, a copy is ticked in one stroke, and with reduced motion none of it moves', async () => {
  for (const reduced of [false, true]) {
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900, null, { harness: true }); const { page } = s;
    try {
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
      await visit(s, '/settings/system');
      const seen = await page.evaluate(async () => {
        const { h, render, held, Toggle, Tabs, FormField, CopyButton } = await import('/assets/js/qa.js');
        // What is moving under `el` that takes time at all: a still page may play an animation of no length.
        const moving = (el) => !el ? [] : el.getAnimations({ subtree: true }).filter((a) => a.effect.getComputedTiming().duration > 0);
        const keys = (as) => as.flatMap((a) => a.effect.getKeyframes().map((k) => k.transform || k.left || k.right || k.strokeDashoffset || ''));
        // React draws a moment after the press, and FinMotion sees it a moment after that: looked for at every frame.
        const soon = (is, ms = 600) => new Promise((r) => { const t0 = performance.now(); const look = () => { if (is()) r(true); else if (performance.now() - t0 > ms) r(false); else requestAnimationFrame(look); }; look(); });
        const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const out = {};
        // FinMotion finds a component as it is added (a MutationObserver): a frame after, it is moving what FinUI drew.
        const t = render(h(Toggle, { 'aria-label': 'Demo' })).el; await frame(); t.click();
        out.knob = await soon(() => keys(moving(t)).some((k) => /scaleX\(1\.[2-9]/.test(k)));
        out.on = t.getAttribute('aria-checked');
        const tb = render(h(Tabs, { label: 'Demo', tabs: ['One', 'Two', 'Three'].map((k) => ({ key: k, label: k, panel: k })) })).el; await frame();
        tb.querySelectorAll('[role=tab]')[2].click();
        out.inchworm = await soon(() => { const edges = moving(tb.querySelector('.fm-tabs__line')); return edges.length === 2 && edges[0].effect.getTiming().delay !== edges[1].effect.getTiming().delay; });
        out.chosen = tb.querySelector('[role=tab][aria-selected="true"]').textContent;
        const f = held(FormField, { id: 'qa-motion', label: 'Minutes' }); await frame(); f.set({ error: 'At most 600.' });
        out.no = await soon(() => moving(f.box.querySelector('input')).length > 0);
        out.said = f.box.querySelector('[role=alert]')?.textContent;
        const c = render(h(CopyButton, { text: '192.168.1.10' })).el; await frame(); c.querySelector('button').click();
        out.stroke = await soon(() => keys(moving(c)).some((x) => x === '1' || x === '0'), 1500);
        return out;
      });
      const want = !reduced;
      eq(seen, { knob: want, on: 'true', inchworm: want, chosen: 'Three', no: want, said: 'At most 600.', stroke: want }, reduced ? 'something moved under reduced motion' : 'a movement is missing');
    } finally { await s.close(); }
  }
});
await journey('FinMotion moves FinUI’s numbers: digits roll, bars rise, a line is drawn, a donut is poured, a heatmap ripples from the day pressed: once each, when first seen, and not at all with reduced motion', async () => {
  for (const reduced of [false, true]) {
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900, null, { harness: true }); const { page } = s;
    try {
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
      await visit(s, '/settings/system');
      const seen = await page.evaluate(async () => {
        const { h, render, held, Odometer, StatTile, BarChart, LineChart, DonutChart, UiHeatmap, Sparkline } = await import('/assets/js/qa.js');
        const frames = (n) => new Promise((r) => { const go = (k) => (k ? requestAnimationFrame(() => go(k - 1)) : r()); go(n); });
        const moving = (el) => (!el ? [] : el.getAnimations({ subtree: true }).filter((a) => a.effect.getComputedTiming().duration > 0));
        const stage = document.createElement('div'); stage.style.cssText = 'position:fixed;inset:0;z-index:999;overflow:auto;background:var(--bg)';
        document.body.append(stage);
        let last; const put = (type, props) => { last?.remove(); last = render(h(type, props), stage); return last.el; };
        const out = {};
        const o = held(Odometer, { value: '1,291', from: '1,284' }, stage); await frames(4);
        out.odometer = moving(o.el).length >= 2;
        o.set({ value: '1,300' }); await frames(4); out.set = o.el.textContent.includes('1,300'); o.remove();
        const t = put(StatTile, { label: 'Plays', value: '3,300', className: 'fm-roll' }); await frames(4);   // rolls up from zero when first seen
        out.tile = moving(t).length > 0;
        const b = put(BarChart, { categories: ['Mon', 'Tue', 'Wed'], series: [{ name: 'Plays', values: [3, 5, 2] }] }); await frames(4);
        const rise = moving(b);
        out.bars = rise.length === 3 && new Set(rise.map((a) => a.effect.getTiming().delay)).size === 3;
        const l = put(LineChart, { labels: ['a', 'b', 'c'], series: [{ name: 'Plays', values: [1, 4, 2] }] }); await frames(4);
        out.line = moving(l.querySelector('.fui-chart__line')).length > 0;
        const d = put(DonutChart, { parts: [{ name: 'Films', value: 46 }, { name: 'Episodes', value: 38 }] }); await frames(4);
        out.donut = moving(d.querySelector('.fui-donut-chart__svg')).length > 0;
        const sp = put(Sparkline, { values: [1, 3, 2, 5], label: 'Plays' }); await frames(4);
        out.spark = moving(sp).length > 0;
        const hm = put(UiHeatmap, { rows: ['Mon', 'Tue', 'Wed'], cols: ['00', '01', '02', '03'], values: [[1, 2, 3, 4], [2, 3, 4, 5], [3, 4, 5, 6]] }); await frames(4);
        const cell = hm.querySelectorAll('.fui-heatmap__cell')[5].getBoundingClientRect();
        hm.querySelector('.fui-heatmap__box').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: cell.left + cell.width / 2, clientY: cell.top + cell.height / 2 }));
        const rings = moving(hm).map((a) => a.effect.getTiming().delay);
        out.ripple = rings.length === 12 && rings.filter((x) => x === 0).length === 1 && new Set(rings).size > 2;
        stage.remove();
        return out;
      });
      const want = !reduced;
      eq(seen, { odometer: want, set: true, tile: want, bars: want, line: want, donut: want, spark: want, ripple: want }, reduced ? 'something moved under reduced motion' : 'a movement is missing');
    } finally { await s.close(); }
  }
});
await journey('FinMotion moves FinUI’s surfaces: notices pile like a hand of cards and fan open when pointed at, a bottom sheet gives like a band and goes home or away, a dialog arrives, and with reduced motion nothing takes time', async () => {
  for (const reduced of [false, true]) {
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900, null, { harness: true }); const { page } = s;
    try {
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
      await visit(s, '/settings/system');
      const seen = await page.evaluate(async () => {
        const { h, toast, openDialog, Drawer, Modal } = await import('/assets/js/qa.js');
        const soon = (is, ms = 600) => new Promise((r) => { const t0 = performance.now(); const look = () => { if (is()) r(true); else if (performance.now() - t0 > ms) r(false); else requestAnimationFrame(look); }; look(); });
        const frames = (n) => new Promise((r) => { const go = (k) => (k ? requestAnimationFrame(() => go(k - 1)) : r()); go(n); });
        // Something moves if an animation under it takes time, or it transitions a movement (a colour fading on --ease may stay).
        const MOVES = ['all', 'transform', 'translate', 'scale', 'rotate', 'opacity'];
        const timed = (el) => {
          // Chromium keeps a CSS animation of 0s as one of 1e-6 s: a millisecond is the least that is time.
          if (el.getAnimations({ subtree: true }).some((a) => a.effect.getComputedTiming().duration > 1)) return true;
          const cs = getComputedStyle(el), props = cs.transitionProperty.split(', '), durs = cs.transitionDuration.split(', ');
          return props.some((p, i) => MOVES.includes(p) && parseFloat(durs[i % durs.length]) > 0.001);
        };
        const out = {};
        const gone = ['Glasshouse finished downloading', 'alice started Sintel', 'The backup is written'].map((text) => toast({ text, sticky: true }));
        await frames(3);
        // Measured once they have come in: under the full suite's load three frames can still be mid-entrance.
        const region = document.querySelector('.fui-toast__region');
        await Promise.race([Promise.all(region.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 3000))]);
        const cards = [...region.querySelectorAll('.fui-toast')];
        const box = (c) => c.getBoundingClientRect();
        const front = cards.find((c) => c.textContent.includes('backup')), back = cards.find((c) => c.textContent.includes('Glasshouse'));
        out.piled = cards.length === 3 && box(back).width < box(front).width && Math.abs(box(back).bottom - box(front).bottom) < 30;
        front.dispatchEvent(new PointerEvent('pointerenter'));
        out.cardsMove = await soon(() => cards.some(timed));   // on their way to the fan
        await new Promise((r) => setTimeout(r, 1500));
        const rs = cards.map(box).sort((a, b) => a.top - b.top);
        out.fanned = rs.every((r, i) => i === 0 || r.top >= rs[i - 1].bottom - 6);
        gone.forEach((g) => g());
        openDialog((d) => h(Drawer, { ...d, title: 'Big Buck Bunny', side: 'bottom' }, '2008 · 10 minutes'));
        await new Promise((r) => setTimeout(r, 1500));   // in, as a person would wait for it before taking hold
        const sheet = document.querySelector('.fui-drawer--bottom'), head = sheet.querySelector('.fui-modal__head'), hb = head.getBoundingClientRect();
        const at = (y) => ({ bubbles: true, pointerId: 1, clientX: hb.left + 40, clientY: y });
        head.dispatchEvent(new PointerEvent('pointerdown', at(hb.top + 10)));
        head.dispatchEvent(new PointerEvent('pointermove', at(hb.top - 300)));
        const up = sheet.getBoundingClientRect().top;
        out.gives = up < hb.top - 4 && up > hb.top - 300;
        head.dispatchEvent(new PointerEvent('pointerup', at(hb.top - 300)));
        out.home = timed(sheet);
        await new Promise((r) => setTimeout(r, 1500));
        const b2 = head.getBoundingClientRect();
        head.dispatchEvent(new PointerEvent('pointerdown', at(b2.top + 10)));
        head.dispatchEvent(new PointerEvent('pointermove', at(b2.top + 10 + sheet.offsetHeight * 0.6)));
        head.dispatchEvent(new PointerEvent('pointerup', at(b2.top + 10 + sheet.offsetHeight * 0.6)));
        await new Promise((r) => setTimeout(r, 1200));
        out.away = !sheet.isConnected;
        const close = openDialog((d) => h(Modal, { ...d, title: 'Remove this play?' }, 'It is gone from every chart.'));
        const dialog = () => [...document.querySelectorAll('.fui-modal')].find((m) => m.textContent.includes('Remove this play?'));
        out.arrives = await soon(() => dialog() && timed(dialog()));
        out.there = !!dialog(); close();
        return out;
      });
      const want = !reduced;
      eq(seen, { piled: true, cardsMove: want, fanned: true, gives: true, home: want, away: true, arrives: want, there: true }, reduced ? 'something took time under reduced motion' : 'a movement is missing');
    } finally { await s.close(); }
  }
});
await journey('FinMotion moves FinUI’s rows and pictures: a sorted table’s rows make room, rows can be dealt in, a poster develops and catches the light, a header gathers as the page scrolls, and with reduced motion nothing takes time', async () => {
  for (const reduced of [false, true]) {
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900, null, { harness: true }); const { page } = s;
    try {
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
      await visit(s, '/settings/system');
      const seen = await page.evaluate(async () => {
        const { h, Fragment, render, DataTable, Poster, PageHeader } = await import('/assets/js/qa.js');
        const soon = (is, ms = 600) => new Promise((r) => { const t0 = performance.now(); const look = () => { if (is()) r(true); else if (performance.now() - t0 > ms) r(false); else requestAnimationFrame(look); }; look(); });
        const frames = (n) => new Promise((r) => { const go = (k) => (k ? requestAnimationFrame(() => go(k - 1)) : r()); go(n); });
        const timed = (el) => el.getAnimations({ subtree: true }).some((a) => a.effect.getComputedTiming().duration > 1);
        const stage = document.createElement('div'); stage.style.cssText = 'position:fixed;inset:0;z-index:999;overflow:auto;background:var(--bg)';
        document.body.append(stage);
        const out = {};
        let last; const put = (type, props, ...children) => { last?.remove(); last = render(h(type, props, ...children), stage); return last.el; };
        const table = { columns: [{ key: 'title', header: 'Title', cell: (r) => r.title }, { key: 'plays', header: 'Plays', cell: (r) => r.plays }], rowKey: (r) => r.title, filter: false,
          rows: [['Sintel', 3], ['Glasshouse', 9], ['Low Orbit', 1], ['Big Buck Bunny', 5]].map(([title, plays]) => ({ title, plays })) };
        const body = () => stage.querySelector('tbody'), order = () => [...body().rows].map((r) => r.cells[0].textContent).join();
        put(DataTable, table); await frames(3);   // a frame for FinMotion to find it
        stage.querySelectorAll('.fui-data-table__sort')[1].click();
        out.room = await soon(() => timed(body()));
        out.sorted = await soon(() => order() === 'Glasshouse,Big Buck Bunny,Sintel,Low Orbit');
        put(DataTable, { ...table, scrollClassName: 'fm-arrive' });   // dealt in when first seen
        out.dealt = await soon(() => timed(body()));
        const img = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="30"><rect width="20" height="30" fill="gray"/></svg>');
        const p = put(Poster, { src: img, name: 'Sintel', size: 'lg', className: 'fm-develop fm-light' });
        await new Promise((r) => { const i = p.querySelector('img'); if (i.complete) r(); else i.addEventListener('load', r, { once: true }); });
        await frames(2);
        out.develops = timed(p);
        const r = p.getBoundingClientRect();
        p.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.right - 2, clientY: r.top + r.height / 2 }));
        await new Promise((res) => setTimeout(res, 900));
        out.leans = /rotateY\((?!0deg)/.test(p.style.transform);
        put(Fragment, null, h(PageHeader, { title: 'Low Orbit', sub: 'Series · 2 seasons', className: 'fm-gathers' }), h('div', { style: { height: '3000px' } })); await frames(2);
        const head = stage.querySelector('.fm-gathers');
        stage.scrollTop = 400; stage.dispatchEvent(new Event('scroll')); await frames(3);
        out.gathers = parseFloat(head.style.getPropertyValue('--fm-gathered')) === 1 && getComputedStyle(head).position === 'sticky';
        stage.remove();
        return out;
      });
      const want = !reduced;
      eq(seen, { room: want, sorted: true, dealt: want, develops: want, leans: true, gathers: true }, reduced ? 'something took time under reduced motion' : 'a movement is missing');
    } finally { await s.close(); }
  }
});
/** The range row of a page, and the panel behind Custom: in a box under it, or a sheet on a phone. */
const rangeOf = (page) => {
  const option = (label) => page.evaluateHandle((l) => [...document.querySelectorAll('main .filters [aria-label="Time range"] [role="radio"]')].find((b) => b.textContent.trim() === l || (l === 'Custom' && b.hasAttribute('aria-haspopup'))), label);
  const it = {
    labels: () => page.$$eval('main .filters [aria-label="Time range"] [role="radio"]', (o) => o.map((b) => b.textContent.trim())),
    chosen: () => page.$$eval('main .filters [aria-label="Time range"] [aria-checked="true"]', (o) => o.map((b) => b.textContent.trim().replace(/\s*–\s*/, '–')).join(', ')),   // the spaces round a dash are the browser's
    press: async (label) => { await (await option(label)).asElement().click(); },
    open: async () => { await it.press('Custom'); await until(() => page.$('.fui-date-range'), 'the panel'); await settled(() => page.$eval('.fui-date-range', (e) => e.getBoundingClientRect().top)); },
    shut: () => until(async () => !(await page.$('.fui-date-range')), 'the panel to go'),
    field: async (end) => (await page.$$('.fui-date-range__fields input'))[end === 'from' ? 0 : 1],
    fields: () => page.$$eval('.fui-date-range__fields input', (i) => i.map((x) => x.value)),
    type: async (end, text) => { await (await it.field(end)).focus(); await page.keyboard.press('Control+A').catch(() => {}); await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await page.keyboard.type(text); },
    said: () => page.$eval('.fui-date-range__said', (e) => e.textContent.trim()),
    foot: async (words) => (await page.evaluateHandle((w) => [...document.querySelectorAll('.fui-date-range__foot button')].find((b) => b.textContent.trim() === w), words)).asElement().click(),
    query: () => { const q = new URL(page.url()).searchParams; return ['days', 'from', 'to'].map((k) => q.get(k)); },
  };
  return it;
};
const SPAN = /[?&]from=(\d{4}-\d\d-\d\d)&to=(\d{4}-\d\d-\d\d)/;
for (const [where, w, h] of [['on a desktop', 1440, 900], ['on a phone', 390, 800]]) {
  await journey(`the days from one to another, ${where}: typed, pressed or dragged, and nothing changes before Apply`, async () => {
    const s = await open(process.env.ADMIN_TOKEN, w, h); const { page } = s, range = rangeOf(page), asked = [];
    page.on('request', (r) => { const u = r.url(); if (u.includes('/api/activity?')) asked.push(addressOf(r).split('/api')[1]); });
    // Which days were asked for, each once: the prefetcher asks for the same ones, for the pages it warms.
    const spans = () => [...new Set(asked.filter((u) => SPAN.test(u)).map((u) => SPAN.exec(u).slice(1).join()))].map((x) => x.split(','));
    try {
      await visit(s, '/activity?days=30');
      eq([await range.labels(), await range.chosen()], [['7d', '30d', '90d', '1y', 'Custom', 'All'], '30d']);
      await range.open();
      eq(await page.evaluate(() => [...document.querySelectorAll('.fui-date-range')].map((e) => [e.closest('[role="dialog"]')?.getAttribute('aria-label') || document.getElementById(e.closest('[role="dialog"]')?.getAttribute('aria-labelledby'))?.textContent, !!e.closest('.fui-sheet')])), [['Custom range', w < 600]], 'a dialog by its name, a sheet on a phone');
      eq(await range.said(), '30 days', 'it opens on the days the page is of');
      const box = await page.$eval('.fui-date-range', (e) => { const r = e.getBoundingClientRect(); return [r.left >= 0, r.right <= innerWidth + 1]; }); eq(box, [true, true], 'within the window');

      // Typed. Said at once how many days it is of; a last day before the first, and what is no day, are refused where they stand.
      await range.type('from', '1 Oct 2026'); await range.type('to', '31 Oct 2026'); await page.keyboard.press('Tab');
      await until(async () => await range.said() === '31 days', '31 days');
      eq([range.query(), spans()], [['30', null, null], []], 'the page changed before Apply');
      for (const [text, why] of [['never', 'no day'], ['1 Sept 2026', 'before the first']]) {
        await range.type('to', text); await range.foot('Apply');
        await until(() => page.$('.fui-date-range__said [role="alert"]'), `${why} to be refused`);
        eq(await page.evaluate(() => [document.activeElement.getAttribute('aria-invalid'), document.activeElement.value]), ['true', text], `${why}: the focus on it, and it as it was typed`);
      }
      eq([range.query(), spans()], [['30', null, null], []], 'what was refused was applied');
      await range.type('to', '31 Oct 2026'); await page.keyboard.press('Enter'); await range.shut();
      await until(() => SPAN.test(page.url()), 'the address'); eq(range.query(), [null, '2026-10-01', '2026-10-31']);
      await until(() => spans().length, 'the plays of those days'); eq(spans(), [['2026-10-01', '2026-10-31']], 'those and no others');
      eq(await range.chosen(), '1–31 Oct', 'the row says which days');
      eq(await page.evaluate(() => document.activeElement.getAttribute('aria-haspopup')), 'dialog', 'the focus is not back on what opened it');

      // Pressed on the calendar: a first day, then a last. In between it asks for the last, and Cancel leaves everything as it was.
      await range.open(); eq(await range.said(), '31 days', 'it opens on the days chosen');
      const day = async (d) => { await (await until(() => page.$(`.fui-date-range .fui-calendar__day[data-day="${d}"]:not([disabled])`), d)).click(); };
      await day('2026-10-06'); await until(async () => /last day/i.test(await range.said()), 'to be asked for the last day');
      eq(await page.evaluate(() => { document.querySelector('.fui-date-range__foot .fui-button--primary').click(); return !!document.querySelector('.fui-date-range'); }), true, 'half a range was applied');
      await day('2026-10-09'); await until(async () => await range.said() === '4 days', 'the 6th to the 9th');
      eq(await range.fields(), ['6 Oct 2026', '9 Oct 2026'], 'the fields say what was pressed');
      await range.foot('Cancel'); await range.shut(); await wait(200);
      eq([range.query(), await range.chosen(), spans().length], [[null, '2026-10-01', '2026-10-31'], '1–31 Oct', 1], 'Cancel changed something');

      // Dragged along the history there is, which begins on the first play. Esc leaves it too, and the page stays.
      await range.open();
      const track = async () => page.$eval('.fui-date-range .fui-slider__track', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top + r.height / 2, r.width]; });
      await page.$eval('.fui-date-range .fui-slider__track', (e) => e.scrollIntoView({ block: 'center' })); await wait(250);
      const [x, y, width] = await track(), [thumb] = await page.$$('.fui-date-range .fui-slider__thumb'), from = await thumb.boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2); await page.mouse.down(); await page.mouse.move(x + width / 2, y, { steps: 5 }); await page.mouse.move(x - 20, y, { steps: 5 }); await page.mouse.up();
      eq((await range.fields())[0], '1 Jan 2025', 'dragged to the end, it is the first day there is');
      eq(await page.$eval('.fui-date-range .fui-slider__thumb', (e) => [e.getAttribute('aria-valuenow'), e.getAttribute('aria-valuetext')]), ['0', '1 Jan 2025']);
      await page.keyboard.press('Escape'); await range.shut(); await wait(200);
      eq([range.query(), new URL(page.url()).pathname, spans().length], [[null, '2026-10-01', '2026-10-31'], '/activity', 1], 'Esc changed something, or left the page');
      eq(await page.evaluate(() => document.activeElement.getAttribute('aria-haspopup')), 'dialog', 'the focus after Esc');
      await range.open(); await range.type('from', '2 Feb 2026'); await range.type('to', '3 Feb 2026'); await range.foot('Apply'); await range.shut();
      await until(async () => await range.chosen() === '2–3 Feb', 'other days');

      // Both are offered again, the newest first; pressed, one is in the fields and still waits for Apply.
      await range.open();
      eq(await page.$$eval('.fui-date-range__recent button', (b) => b.map((e) => e.textContent.trim().replace(/\s*–\s*/, '–'))), ['2–3 Feb', '1–31 Oct'], 'recently used');
      await page.evaluate(() => document.querySelectorAll('.fui-date-range__recent button')[1].click());
      await until(async () => (await range.fields()).join() === '1 Oct 2026,31 Oct 2026', 'the recent days in the fields'); eq(range.query()[1], '2026-02-02', 'applied without being asked');
      await range.foot('Apply'); await until(async () => range.query()[1] === '2026-10-01', 'October again');

      // Remembered on the next page, however it is reached, and a range with a name takes its place whole.
      const wanted = page.waitForRequest((r) => /\/api\/users\?/.test(r.url()) && SPAN.test(r.url()), { timeout: 8000 });
      await page.evaluate(() => { const a = document.createElement('a'); a.href = '/users'; document.body.append(a); a.click(); a.remove(); });
      await wanted; await until(async () => await range.chosen() === '1–31 Oct', 'the same days on the next page');
      await visit(s, '/activity'); eq(await range.chosen(), '1–31 Oct', 'the same days on a page opened afresh');
      await range.press('7d'); await until(() => /days=7/.test(page.url()), 'seven days'); eq([range.query(), await range.chosen()], [['7', null, null], '7d']);

      // Addresses: one from before there was a choice, and one that names the days, the wrong way round too.
      await visit(s, '/activity?days=90'); eq(await range.chosen(), '90d', 'an address of before');
      asked.length = 0; await visit(s, '/activity?from=2026-10-31&to=2026-10-01'); eq([await range.chosen(), spans()[0]], ['1–31 Oct', ['2026-10-01', '2026-10-31']]);
      await visit(s, '/activity?from=soon&to=2026-10-01'); eq(await range.labels(), ['7d', '30d', '90d', '1y', 'Custom', 'All'], 'days that are none are as if they were not there');
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
  });
}
await journey('the days from one to another are typed the way this person writes days', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s, range = rangeOf(page);
  try {
    await page.evaluateOnNewDocument(() => { try { localStorage.setItem('finstats.dateFormat', 'mm/dd/yyyy'); } catch { /* none */ } });
    await visit(s, '/activity?from=2026-03-04&to=2026-03-09'); await range.open();
    eq(await range.fields(), ['03/04/2026', '03/09/2026'], 'written so');
    await range.type('from', '02/03/2026'); await range.foot('Apply'); await until(() => range.query()[1] === '2026-02-03', 'the 3rd of February, not the 2nd of March');
  } finally { await s.close(); }
});
await journey('on every phone the range and the people share one line, and nothing is wider than the window, with days of one’s own chosen too', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 390, 800); const { page } = s, wrong = [];
  try {
    for (const width of [320, 340, 360, 375, 390, 412, 430, 480, 520, 560]) {
      await page.setViewport({ width, height: 800 });
      for (const route of ['/?days=30', '/activity?days=30', '/activity?from=2025-12-28&to=2026-01-04', '/security?days=0']) {
        await visit(s, route);
        const at = await page.evaluate(() => {
          const box = (q) => document.querySelector(`main .filters ${q}`)?.getBoundingClientRect(), range = box('[aria-label="Time range"]'), people = box('.fui-combobox');
          // The row of ranges may scroll in itself where it has to; nothing else may.
          return { apart: Math.round(Math.abs((range.top + range.bottom) / 2 - (people.top + people.bottom) / 2)), over: document.documentElement.scrollWidth - innerWidth, right: Math.round(Math.max(range.right, people.right) - innerWidth), covers: range.right > people.left + 1 && people.right > range.left + 1 && range.bottom > people.top + 1 && people.bottom > range.top + 1 };
        });
        if (at.apart > 2 || at.over > 0 || at.right > 0 || at.covers) wrong.push(`${width} px, ${route}: ${JSON.stringify(at)}`);
      }
    }
    eq(wrong, []);
  } finally { await s.close(); }
});

// The other ranges of a page are fetched before anybody presses one (lib/presets-ahead.ts). `hold` keeps back the answer to
// a range for so many ms; what was asked, and when each was answered, is kept.
async function rangesAsked(s, hold = {}) {
  const asked = []; await s.page.setRequestInterception(true);
  s.page.on('request', async (r) => {
    const days = /\/api\/people\/[^/?]+\?.*days=(\d+)/.exec(r.url())?.[1];
    if (days === undefined) return r.continue();
    const it = { days, from: Date.now(), until: null }; asked.push(it);
    if (hold[days]) await wait(hold[days]);
    r.continue().catch(() => {}); s.page.waitForResponse((x) => x.request() === r, { timeout: 15000 }).then(() => { it.until = Date.now(); }, () => {});
  });
  asked.of = (days) => asked.filter((x) => x.days === String(days)).length;
  asked.ahead = () => asked.slice(1).map((x) => x.days);
  return asked;
}
const ELSEWHERE = '/settings/system', PERSON = `/people/${person}`;
const goTo = (page, to) => page.evaluate((href) => { const a = document.createElement('a'); a.href = href; document.body.append(a); a.click(); a.remove(); }, to);
await journey('the other ranges are ready before they are pressed: each fetched once, one after another, and not again within a minute', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s, range = rangeOf(page);
  try {
    const hold = { 7: 150, 90: 150, 365: 150, 0: 150 }, asked = await rangesAsked(s, hold), num = (n) => new Intl.NumberFormat('en-GB').format(n);
    await visit(s, `${PERSON}?days=30`);
    await until(() => asked.length >= 5 && asked.every((x) => x.until), 'the four others', 15000); await wait(600);
    eq([asked[0].days, asked.ahead().sort()], ['30', ['0', '365', '7', '90']], 'the page’s own first, then each of the others, once');
    for (let i = 1; i < asked.length; i++) assert(asked[i].from >= asked[i - 1].until - 5, `${asked[i].days} was asked for ${asked[i - 1].until - asked[i].from} ms before ${asked[i - 1].days} was answered`);
    // There and back: the page asks again for what it shows, and for nothing ahead of it.
    await goTo(page, ELSEWHERE); await until(() => page.$('#system, main .fui-card'), 'another page'); await goTo(page, `${PERSON}?days=30`); await until(() => asked.of(30) === 2, 'the page’s own again'); await wait(1500);
    eq(asked.length, 6, `fetched again within a minute: ${asked.slice(6).map((x) => x.days)}`);
    // Pressed, it stands there at once, from what was fetched: the answer it asks for behind that is held back here.
    const all = num((await ok(`/api${PERSON}?days=0`)).totals.plays), plays = () => page.$$eval('main .fui-stat-tile', (t) => t.find((x) => x.querySelector('.fui-stat-tile__label')?.textContent.trim() === 'Plays')?.querySelector('.fui-stat-tile__value').textContent.trim());
    const was = await plays(); assert(was && was !== all, `the two ranges have the same figure, ${was}, and prove nothing`);
    hold[0] = 3000; const t0 = Date.now(); await range.press('All');
    await until(async () => await plays() === all, `${all} plays of all time`, 2500); const took = Date.now() - t0; assert(took < 1500, `shown after ${took} ms`);
    await until(() => asked.of(0) === 2, 'the fresh answer asked for behind it'); await until(() => asked.filter((x) => x.days === '0')[1].until, 'and here');
    eq(s.problems, []);
  } finally { await s.close(); }
});
await journey('a range pressed while it is on its way is not asked for twice', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s, range = rangeOf(page);
  try {
    const asked = await rangesAsked(s, { 7: 1500 });
    await visit(s, `${PERSON}?days=30`); await until(() => asked.of(7) === 1, 'the first of the others', 15000);
    await range.press('7d'); await until(() => /days=7/.test(page.url()), 'seven days');
    await until(() => asked.find((x) => x.days === '7').until, 'its answer'); await until(async () => !(await page.$('main [aria-busy="true"]')), 'the page of seven days');
    eq(asked.of(7), 1, 'asked for again while it was on its way');
    eq(s.problems, []);
  } finally { await s.close(); }
});
await journey('nothing is fetched ahead in a tab nobody sees, nor after a range that took the server three seconds', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900), slow = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await s.page.evaluateOnNewDocument(() => { window.__hidden = true; Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__hidden }); });
    const unseen = await rangesAsked(s), dear = await rangesAsked(slow, { 7: 3300 });
    await Promise.all([visit(s, `${PERSON}?days=30`), visit(slow, `${PERSON}?days=30`)]);
    await until(() => dear.find((x) => x.days === '7')?.until, 'the dear one', 15000); await wait(2500);
    eq(unseen.ahead(), [], 'fetched ahead while hidden'); eq(dear.ahead(), ['7'], 'asked on after one that took three seconds');
    await s.page.evaluate(() => { window.__hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
    await until(() => unseen.length === 5, 'the others, once the tab is seen', 10000);
  } finally { await s.close(); await slow.close(); }
});
await journey('the filters stay on screen while a page scrolls: the range can be changed from the bottom of the page, below the phone’s top bar, and nothing covers it', async () => {
  // 2.2.0: the range sat at the top of the page only, so seeing All instead of 7d from the bottom of a long page meant
  // scrolling all the way back up.
  for (const [w, h, under] of [[1440, 900, 0], [390, 800, 48]]) {
    const s = await open(process.env.ADMIN_TOKEN, w, h); const { page } = s;
    try {
      for (const route of ['/activity?days=0', '/', `/items/${series}?days=0`]) {
        const where = `${route} at ${w}`;
        await visit(s, route);
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const y = await settled(() => page.evaluate(() => Math.round(window.scrollY)));
        assert(y > 300, `${where}: the page is too short to prove anything (scrolled ${y} px)`);
        const bar = await page.$eval('main .filters[role="group"]', (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
        assert(bar.top >= under - 1 && bar.bottom <= h, `${where}: the filters scrolled away (top ${Math.round(bar.top)}, bottom ${Math.round(bar.bottom)})`);
        // On screen and on top: the 7d button is what a press there reaches, not the page scrolled under it.
        const hit = await page.$eval('main .filters .fui-segmented__option', (o) => { const r = o.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!e && o.contains(e); });
        assert(hit, `${where}: something covers the filters`);
        await page.click('main .filters .fui-segmented__option');
        await until(() => new URL(page.url()).searchParams.get('days') === '7', `${where}: 7d pressed from the bottom to reach the address`);
        await page.evaluate(() => { try { localStorage.removeItem('finstats.days'); } catch {} });
      }
    } finally { await s.close(); }
  }
});
await journey('pipeline: the requests and upcoming filters stay on screen while the page scrolls, as the range does everywhere else', async () => {
  // 2.2.0: the requests tab's filters (which requests, the person, the search) and upcoming's span sat at the top only.
  for (const [w, h, under] of [[1440, 900, 0], [390, 800, 48]]) {
    const s = await open(process.env.ADMIN_TOKEN, w, h); const { page } = s;
    try {
      for (const [route, ready, option, param, want] of [['/pipeline?tab=requests', 'table.requests tbody tr', 'Open', 'status', 'open'], ['/pipeline?tab=upcoming', '.agenda-day', '90 days', 'days', '90']]) {
        const where = `${route} at ${w}`;
        await visit(s, route); await page.waitForSelector(ready);
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const y = await settled(() => page.evaluate(() => Math.round(window.scrollY)));
        assert(y > 300, `${where}: the page is too short to prove anything (scrolled ${y} px)`);
        const bar = await page.$eval('main .filters[role="group"]', (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
        assert(bar.top >= under - 1 && bar.bottom <= h, `${where}: the filters scrolled away (top ${Math.round(bar.top)}, bottom ${Math.round(bar.bottom)})`);
        const hit = await page.evaluate((label) => { const o = [...document.querySelectorAll('main .filters .fui-segmented__option')].find((b) => b.textContent.trim() === label); if (!o) return false; const r = o.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (!e || !o.contains(e)) return false; o.click(); return true; }, option);
        assert(hit, `${where}: something covers the filters`);
        await until(() => new URL(page.url()).searchParams.get(param) === want, `${where}: ${option} pressed from the bottom to reach the address`);
        await page.evaluate(() => { try { localStorage.removeItem('finstats.upcomingDays'); } catch {} });
      }
    } finally { await s.close(); }
  }
});
await journey('pipeline → Upcoming: Export .ics downloads what the page shows, follows its filters, and says it is a snapshot', async () => {
  // 2.3.0: a same-origin link with download, carrying the page's own filters; the calendar that stays current is a key's.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await visit(s, '/pipeline?tab=upcoming&days=14');
    const link = () => s.page.$eval('main a[download]', (a) => ({ href: a.getAttribute('href'), download: a.getAttribute('download'), text: a.textContent.trim() }));
    const first = await until(link, 'the export link');
    eq([first.text, first.download], ['Export .ics', 'finstats-upcoming.ics']);
    const u = new URL(first.href, BASE);
    eq([u.origin, u.pathname, u.searchParams.get('days'), u.searchParams.get('mine')], [BASE, '/api/upcoming.ics', '14', null]);
    await s.page.evaluate(() => [...document.querySelectorAll('main button, main [role="radio"]')].find((b) => b.textContent.trim() === '30 days').click());
    await s.page.evaluate(() => [...document.querySelectorAll('main button, main [role="radio"]')].find((b) => b.textContent.trim() === 'Only what I watch').click());
    const after = new URL((await until(async () => { const l = await link(); return l.href.includes('days=30') && l.href.includes('mine=') ? l : false; }, 'the link to follow the filters')).href, BASE);
    eq([after.searchParams.get('days'), after.searchParams.get('mine')], ['30', 'true']);
    const got = await s.page.evaluate(async (href) => { const r = await fetch(href); return [r.status, r.headers.get('content-type'), (await r.text()).slice(0, 15)]; }, after.href);
    eq(got, [200, 'text/calendar; charset=utf-8', 'BEGIN:VCALENDAR']);
    const help = await s.page.$eval('main .upcoming-export-help', (p) => ({ text: p.textContent, href: p.querySelector('a')?.getAttribute('href') }));
    assert(/snapshot/i.test(help.text) && /will not update/i.test(help.text), help.text);
    eq(help.href, '/settings/keys');
    assert(!s.problems.length, s.problems.join('\n'));
  } finally { await s.close(); }
});
await journey('the geolocation database says the year it was built, in US English too', async () => {
  // 2.0.3: the date was cut at the first comma, which in en-US is the one inside the date: "built Sep 1".
  // Dates follow the language chosen in FinStats (2.3.0), not the browser's locale.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900, 'en-US');
  try {
    await visit(s, '/security?days=0');
    const line = await until(() => s.page.$eval('.attribution', (e) => e.textContent).catch(() => false), 'the attribution line');
    assert(/built [A-Z][a-z]{2} \d{1,2}, \d{4}/.test(line), line);
  } finally { await s.close(); }
});
await journey('now playing: a paused viewer who scrubs is shown where they are now', async () => {
  // 2.0.3: while paused the ticker stands still, and a correction was set one short for a beat that never
  // came: the card kept the old position until the viewer pressed play.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    // The server's words, put in the mouth of the live channel: the pages' own socket, answering what this check says.
    await s.page.evaluateOnNewDocument(() => {
      window.WebSocket = class extends EventTarget {
        constructor() { super(); window.__live = this; setTimeout(() => this.onmessage({ data: '{"type":"hello"}' }), 0); }
        send() {} close() {}
      };
      window.__says = (position_s) => window.__live.onmessage({ data: JSON.stringify({ type: 'now_playing', data: { sessions: [{ key: 'k1', user_id: '1:u1', user_name: 'alice', item_id: '1:i1', item_name: 'Big Buck Bunny', item_type: 'Movie',
        runtime_s: 7200, position_s, is_paused: true, play_method: 'DirectPlay', client: 'Jellyfin Web', device_name: 'Living Room TV' }] } }) });
    });
    for (const layout of ['finstats', 'simple']) {   // the clock is one, the cards are each layout's own
      await s.page.evaluateOnNewDocument((l) => { try { localStorage.setItem('finstats.layout', l); } catch { /* none */ } }, layout);
      await visit(s, '/');
      const time = () => s.page.evaluate(() => [...document.querySelectorAll('[data-np-key="k1"]')].map((e) => e.textContent.match(/[\d:]+ \/ [\d:]+/)?.[0]).join());
      await s.page.evaluate(() => window.__says(100));
      await until(async () => await time() === '1:40 / 2:00:00', `${layout}: the paused stream where it is`);
      await s.page.evaluate(() => window.__says(3720));
      await until(async () => await time() === '1:02:00 / 2:00:00', `${layout}: the paused stream where its viewer scrubbed to`, 1300);
    }
  } finally { await s.close(); }
});
await journey('now playing: a transcode Jellyfin did in software says Software, not NONE', async () => {
  // 2.3.0 keeps Jellyfin's "none" (it said software) apart from nothing (it did not say); the card still reads both as Software.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900, null, { harness: true });
  try {
    await visit(s, '/settings/system');
    const said = await s.page.evaluate(async () => {
      const { h, render, NowPlayingList } = await import('/assets/js/qa.js');
      const card = (hw) => render(h(NowPlayingList, { sessions: [{ key: 'k-' + hw, user_id: 'u1', user_name: 'alice', item_id: 'i1', item_name: 'Big Buck Bunny', item_type: 'Movie',
        runtime_s: 600, position_s: 60, is_paused: false, play_method: 'Transcode', client: 'Jellyfin Web', device_name: 'Living Room TV',
        transcode: { video_codec: 'h264', audio_codec: 'aac', is_video_direct: false, is_audio_direct: true, hw_accel: hw, reasons: ['VideoCodecNotSupported'], progress: 0.5 } }] })).el;
      const hardware = (el) => { const dt = [...el.querySelectorAll('dt, .fui-facts__label, span, div')].find((x) => x.textContent.trim() === 'Hardware'); return dt && dt.nextElementSibling ? dt.nextElementSibling.textContent.trim() : el.textContent.match(/Hardware\s*([A-Za-z]+)/)?.[1]; };
      return [hardware(card('none')), hardware(card(null)), hardware(card('vaapi'))];
    });
    eq(said, ['Software', 'Software', 'VAAPI']);
  } finally { await s.close(); }
});
await journey('a page that joined a prefetch still gets its answer when a write cancels the prefetch', async () => {
  // 2.0.3: the page's request was the prefetch's promise; a save meanwhile aborted the prefetch, and the page
  // took that abort for its own and drew nothing: a blank page with no error and no retry.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900, null, { harness: true });
  try {
    await visit(s, '/settings/system');
    const got = await s.page.evaluate(async () => {
      const { api, shareRequestsOf } = await import('/assets/js/qa.js');
      const prefetch = new AbortController(), mine = new AbortController();
      shareRequestsOf(prefetch.signal);
      const warm = api.get('/summary', { days: 3 }, { signal: prefetch.signal }).catch((e) => e.name);
      const page = api.get('/summary', { days: 3 }, { signal: mine.signal });
      prefetch.abort();
      try { const d = await page; await warm; return d && typeof d === 'object' ? 'answered' : 'empty'; } catch (e) { return 'threw ' + e.name; }
    });
    eq(got, 'answered');
  } finally { await s.close(); }
});
await journey('server → Jobs: a job with no estimate yet reads "about … left", the dots cycling where the time will go', async () => {
  // 2.0.7, the owner's words: "about . left", "about .. left", "about ... left" instead of "ETA…".
  const t = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await t.page.setRequestInterception(true);
    t.page.on('request', (r) => {
      if (!r.url().includes('/api/jellyfin/jobs')) return r.continue();
      const now = Math.floor(Date.now() / 1000);
      r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ running: 1, fetched_at: now, jobs: [{ id: 'j', key: 'RefreshTrickplayImages',
        name: 'Generate Trickplay Images', state: 'Running', running: true, progress: 1.3, eta_s: null, watching_since: now - 20, unchanged_for_s: 0,
        what: 'Makes the small pictures shown while seeking.', schedule: [], last_duration_s: null }] }) });
    });
    await visit(t, '/server/jobs');
    const said = await until(() => t.page.$eval('.job-working', (e) => [...e.querySelectorAll('[aria-hidden="true"]')].map((x) => x.textContent).join('|')).catch(() => false), 'the running job');
    eq(said, 'about|...|left');
    const all = await t.page.$eval('.job-meta', (e) => e.textContent);
    assert(!/ETA/.test(all), all);
  } finally { await t.close(); }
});
await journey('Esc on a title opened in a new tab stays in finstats, even after a step to another title and back', async () => {
  // 2.0.3: Esc went back through the browser's history whenever finstats had shown another page before, even
  // when that page was not the history entry behind this one: the second Esc left the app for the new-tab page.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
  try {
    await page.goto('about:blank');
    await visit(s, `/items/${series}?days=0`);
    await page.click('.cast-person');
    await until(() => /\/people\//.test(page.url()), 'the person page to open');
    await page.keyboard.press('Escape');
    await until(() => page.url().includes(`/items/${series}`), 'Esc back to the title');
    await wait(300);
    await page.keyboard.press('Escape');
    await wait(800);
    assert(page.url().startsWith(BASE), `Esc left finstats for ${page.url()}`);
  } finally { await s.close(); }
});
await journey('an address with a broken %-escape opens the not-found page, not a spinner for ever', async () => {
  // 2.0.3: decodeURIComponent threw inside the router, the boot never finished and the page stayed a spinner.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await s.page.goto(BASE + '/items/%ZZ', { waitUntil: 'networkidle2' });
    await until(() => s.page.evaluate(() => !!document.querySelector('main') && document.querySelector('main').innerText.trim().length > 0), 'a page to be drawn');
    assert(!s.problems.some((p) => p.startsWith('exception')), s.problems.join('\n'));
  } finally { await s.close(); }
});
// ------------------------------------------------------------------------------------------------ addresses and ids
// Ids carry their server since 2.5.0 (DECISIONS "Servers", "Front-end" 14 and 15): every id of a person, a title, a
// library or somebody credited is `1:` and what Jellyfin calls it, in every answer of the API and in every address of a
// page. An address from before (a bookmark, a link in an old notification, a script) names them bare and must open the
// same page: `router.js` reads a bare `:id` segment and the id-carrying queries (`ids.js` `ID_QUERIES`) as the first
// server's and rewrites the address once, in place. The ids below are read from this instance's own API, never written
// here, so what the journeys hold FinStats to is what it hands out.
if (mine(at)) section('Addresses and ids');
let realIdsRead = null;
/** Two people, a show, a library and somebody credited, as this instance's API names them. */
const realIds = () => (realIdsRead ||= (async () => {
  const people = (await ok('/api/users?days=0')).users.filter((u) => u.plays > 0 && u.id !== ADMIN).sort((a, b) => b.plays - a.plays);
  const libraries = (await ok('/api/libraries?days=0')).libraries.filter((l) => !l.removed).sort((a, b) => b.plays - a.plays);
  const play = (await ok(`/api/activity?days=0&user_id=${encodeURIComponent(people[0].id)}&per_page=50`)).rows.find((p) => p.series_id);
  const credited = (await ok('/api/people')).items[0];
  const ids = { user: people[0].id, other: people[1].id, title: play.series_id, library: libraries[0].id, person: credited.id };
  for (const [what, id] of Object.entries(ids)) assert(/^1:[0-9a-f]{32}$/.test(id), `the API names a ${what} ${id}: not a server, a colon and 32 hex digits`);
  return { ...ids, userName: people[0].name, otherName: people[1].name };
})());
/** A browser whose every step in its history is written down from its first script on (`steps`), with every address it
 *  asks the API (`asked`, read as it means) and every full load of a page (`loads`). */
async function tracked(token = process.env.ADMIN_TOKEN, { simple = false } = {}) {
  const s = await open(token, 1440, 900); const { page } = s;
  await page.evaluateOnNewDocument((simple) => {
    if (simple) { try { localStorage.setItem('finstats.layout', 'simple'); } catch { /* none */ } }
    window.__steps = [];
    for (const how of ['pushState', 'replaceState']) { const real = history[how]; history[how] = function (state, title, url) { window.__steps.push([how, String(url)]); return real.apply(this, arguments); }; }
  }, simple);
  const asked = [], loads = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/')) asked.push(addressOf(u.pathname + u.search));
    else if (r.isNavigationRequest() && r.frame() === page.mainFrame()) loads.push(u.pathname + u.search);
  });
  return { ...s, asked, loads,
    here: () => page.evaluate(() => location.pathname + location.search + location.hash),
    steps: () => page.evaluate(() => window.__steps),
    /** What the page has drawn, enough to tell one page from another and a page from its error. */
    drawn: () => page.evaluate(() => {
      const c = document.querySelector('#content') || document.querySelector('main');
      return { title: document.title, h1: c.querySelector('h1')?.textContent.trim() || null, cards: [...c.querySelectorAll('.fui-card__title')].map((e) => e.textContent.trim()),
        rows: c.querySelectorAll('table tbody tr').length, failed: !!c.querySelector('.fui-error, .fui-empty') };
    }),
    /** A link in the page pressed, as one in an old notification would be: the app's own navigation, no load. */
    press: (href) => page.evaluate((r) => { const a = document.createElement('a'); a.href = r; document.body.append(a); a.click(); a.remove(); }, href) };
}
/** `id` with no server in front of it, anywhere in `text`. */
const namedBare = (text, id) => new RegExp(`(?<![0-9]:)${bareOf(id)}`).test(text);
/** Nothing went wrong but what the journey itself provoked (`but`: a pattern of problems that are its point). */
const quiet = (s, where, but = null) => { const bad = s.problems.filter((p) => !(but && but.test(p))); assert(!bad.length, `${where}:\n${bad.join('\n')}`); };

/** `work(t, item)` for every item, on up to `n` tracked browsers at once: these journeys are page after page, and each
 *  case stands alone. The first case that fails is the journey's failure. */
async function onSeveral(n, items, work, opts) {
  const pool = await Promise.all(Array.from({ length: Math.min(n, items.length) }, () => tracked(process.env.ADMIN_TOKEN, opts)));
  let next = 0;
  try { await Promise.all(pool.map(async (t) => { for (;;) { const i = next++; if (i >= items.length) return; await work(t, items[i], i); } })); }
  finally { await Promise.all(pool.map((t) => t.close().catch(() => {}))); }
}
/** Has the page drawn what `page0` was? Waits for it, and says what differs when it never does. */
const sameAs = (t, page0, what) => until(async () => JSON.stringify(await t.drawn()) === JSON.stringify(page0), what).catch(async () => eq(await t.drawn(), page0, what));
const licences = async (t) => { await visit(t, '/licenses'); await until(() => t.page.$('.lic-table'), 'the licences'); };

await journey('ids: an address from before 2.5.0 opens the same page of a person, a title, a library and somebody credited, rewritten in place once, with nothing left behind for Back', async () => {
  const ids = await realIds();
  const whole = async (t, [kind, id, within]) => {
    const now = `/${kind}/${id}?days=0`, old = `/${kind}/${bareOf(id)}?days=0`, api = `/api/${kind}/${id}`;
    await visit(t, now); quiet(t, now);
    const page0 = await t.drawn();
    assert(page0.h1 && !page0.failed && page0.cards.length, `${now} drew nothing to compare with: ${JSON.stringify(page0)}`);
    // A saved address: another page first, then the old address by a full load, as a bookmark opens.
    await licences(t);
    t.asked.length = 0; t.loads.length = 0;
    await visit(t, old); quiet(t, old);
    eq(await t.here(), now, `${old}: the address after it opened`);
    eq(t.loads, [old], `${old}: full loads of the page (the rewrite is in place, never a load)`);
    const steps = await t.steps();
    eq(steps.filter(([, url]) => url.split('?')[0] === now.split('?')[0]).slice(0, 1), [['replaceState', now]], `${old}: the first step to its own address`);
    eq(steps.filter(([how]) => how === 'pushState'), [], `${old}: entries added to the history by opening it`);
    eq(steps.filter(([, url]) => namedBare(url, id)), [], `${old}: steps that still name the id without its server`);
    await sameAs(t, page0, `${old} to draw what ${now} drew`);
    assert(t.asked.some((a) => a.startsWith(api)), `${old}: the page never asked ${api}: ${t.asked.filter((a) => a.includes(bareOf(id))).join(' ')}`);
    eq(t.asked.filter((a) => namedBare(a, id)), [], `${old}: asked of the API without its server`);
    // Back is the page before, not the old spelling again; Forward is the page under its new address.
    await t.page.goBack({ waitUntil: 'networkidle2' });
    await until(async () => (await t.here()) === '/licenses' && await t.page.$('.lic-table'), `Back from ${old} to be the licences`);
    await t.page.goForward({ waitUntil: 'networkidle2' });
    await until(async () => (await t.here()) === now, `Forward from the licences to be ${now}`);
    if (!within) return;   // the router is one: a person and a title show it within the app too
    // The same from a link pressed inside the app: one entry for the page, and the page is not loaded again.
    await licences(t);
    const length0 = await t.page.evaluate(() => { window.__steps.length = 0; window.__same = true; return history.length; });
    t.loads.length = 0;
    await t.press(old);
    await until(async () => (await t.here()) === now, `a link to ${old} to end at ${now}`);
    await sameAs(t, page0, `a link to ${old} to draw what ${now} drew`);
    eq([await t.page.evaluate(() => window.__same), t.loads], [true, []], `a link to ${old} loaded the page again`);
    const within2 = await t.steps();
    eq(within2.filter(([how]) => how === 'pushState'), [['pushState', old]], `a link to ${old}: entries added`);
    eq(within2.slice(1).filter(([, url]) => namedBare(url, id)), [], `a link to ${old}: steps after the first that name the id without its server`);
    eq(await t.page.evaluate(() => history.length), length0 + 1, `a link to ${old}: the history grew by`);
    await t.page.goBack();
    await until(async () => (await t.here()) === '/licenses' && await t.page.$('.lic-table'), `Back from a link to ${old} to be the licences`);
    quiet(t, `a link to ${old}`);
  };
  // The pages under a person and a library, an id as Jellyfin writes it in its own addresses (dashes, capitals), an
  // address closed with a slash and one with its colon escaped: each is the one address its page has. The last is an
  // address with nothing old in it, which is not touched at all.
  const dashed = bareOf(ids.user).toUpperCase().replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  const others = async (t) => {
    for (const [old, now] of [[`/users/${bareOf(ids.user)}/timeline`, `/users/${ids.user}/timeline`], [`/libraries/${bareOf(ids.library)}/titles`, `/libraries/${ids.library}/titles`],
      [`/users/${bareOf(ADMIN)}/watchlist`, `/users/${ADMIN}/watchlist`], [`/users/${dashed}?days=7`, `/users/${ids.user}?days=7`], [`/users/${bareOf(ids.user)}/?days=7#top`, `/users/${ids.user}?days=7#top`],
      [`/items/${encodeURIComponent(ids.title)}`, `/items/${ids.title}`], [`/users/${ids.user}?days=7`, `/users/${ids.user}?days=7`]]) {
      await t.page.goto('about:blank');
      await visit(t, old); quiet(t, old);
      eq(await t.here(), now, `${old}: the address after it opened`);
      const steps = await t.steps();
      eq(steps.filter(([how]) => how === 'pushState'), [], `${old}: entries added to the history`);
      if (old === now) eq(steps.filter(([, url]) => url.startsWith('/users/') && url !== now), [], 'an address with nothing old in it was rewritten');
      const page = await t.drawn();
      assert(page.h1 && !page.failed, `${old} did not open its page: ${JSON.stringify(page)}`);
    }
  };
  await onSeveral(5, [['users', ids.user, true], ['items', ids.title, true], ['libraries', ids.library, false], ['people', ids.person, false], others], (t, item) => (typeof item === 'function' ? item(t) : whole(t, item)));
});

await journey('ids: an id in a query filters as it did and is rewritten in the address, in a list too and with the path in one step; all, and an address with nothing old in it, stay as written', async () => {
  const ids = await realIds();
  const q = (id) => encodeURIComponent(id);   // as the app itself writes a query (URLSearchParams): the colon as %3A, a comma as %2C
  const both = `${ids.user},${ids.other}`;
  // [the address from before, the address it becomes, the ids it names, whose plays the rows drawn must be, whether Back is tried]
  const rewritten = [
    [`/activity?days=0&user_id=${bareOf(ids.user)}`, `/activity?days=0&user_id=${q(ids.user)}`, [ids.user], [ids.user], true],
    [`/activity?days=0&user_id=${bareOf(ids.user)},${bareOf(ids.other)}`, `/activity?days=0&user_id=${q(both)}`, [ids.user, ids.other], [ids.user, ids.other]],
    [`/activity?days=0&user_id=${ids.user},${bareOf(ids.other)}`, `/activity?days=0&user_id=${q(both)}`, [ids.user, ids.other], [ids.user, ids.other]],
    [`/activity?days=0&series_id=${bareOf(ids.title)}`, `/activity?days=0&series_id=${q(ids.title)}`, [ids.title], null],
    [`/server/health?library_id=${bareOf(ids.library)}`, `/server/health?library_id=${q(ids.library)}`, [ids.library], null],
    [`/recap?year=2025&user=${bareOf(ids.user)}`, `/recap?year=2025&user=${q(ids.user)}`, [ids.user], null],
    // Path and query both from before: one step puts both right.
    [`/users/${bareOf(ids.user)}/timeline?libraries=${bareOf(ids.library)}`, `/users/${ids.user}/timeline?libraries=${q(ids.library)}`, [ids.user, ids.library], null, true],
  ];
  // Nothing old in it: left exactly as it came, whichever way it writes its colon. `all` is a word, not an id.
  const untouched = ['/activity?days=0&user_id=all', `/libraries/${ids.library}?libraries=all`, `/activity?user_id=${ids.user}&days=7`, `/activity?user_id=${q(ids.user)}&days=7`, '/activity?days=7', '/activity?days=0&user_id='];
  const one = async (t, item) => {
    await t.page.goto('about:blank');
    if (typeof item === 'string') {
      await visit(t, item); quiet(t, item);
      eq((await t.steps()).filter(([, url]) => url !== item), [], `${item}: steps to another address than its own`);
      eq(await t.here(), item, `${item} was rewritten`);
      return;
    }
    const [old, now, named, people, back] = item;
    await visit(t, now); quiet(t, now);
    const page0 = await t.drawn();
    assert(page0.h1 && !page0.failed, `${now} drew nothing to compare with: ${JSON.stringify(page0)}`);
    eq(await t.here(), now, `${now}: an address with nothing old in it`);
    if (back) await licences(t); else await t.page.goto('about:blank');
    t.asked.length = 0; t.loads.length = 0;
    await visit(t, old); quiet(t, old);
    eq(await t.here(), now, `${old}: the address after it opened`);
    eq(t.loads, [old], `${old}: full loads of the page`);
    const steps = await t.steps();
    eq(steps[0], ['replaceState', now], `${old}: the first step the page took`);
    eq(steps.filter(([how]) => how === 'pushState'), [], `${old}: entries added to the history by opening it`);
    eq(steps.filter(([, url]) => named.some((id) => namedBare(addressOf(url), id))), [], `${old}: steps that still name an id without its server`);
    await sameAs(t, page0, `${old} to draw what ${now} drew`);
    for (const id of named) {
      assert(t.asked.some((a) => a.includes(id)), `${old}: the page asked the API nothing about ${id}`);
      eq(t.asked.filter((a) => namedBare(a, id)), [], `${old}: asked of the API without its server`);
    }
    if (people) {
      // The filter is the one meant: every play drawn is one of theirs, and as many are drawn as the API tells.
      const told = (await ok(`/api/activity?days=0&user_id=${q(people.join(','))}&page=1&per_page=50`)).rows;
      const whose = await t.page.$$eval('main table tbody tr', (rows) => rows.map((r) => r.querySelector('a[href^="/users/"]')?.getAttribute('href')));
      assert(told.length && told.every((p) => people.includes(p.user_id)), `the API's own answer for ${people.join(',')} is of somebody else, or of nobody`);
      eq(whose.length, told.length, `${old}: plays drawn`);
      eq([...new Set(whose)].sort(), [...new Set(told.map((p) => `/users/${p.user_id}`))].sort(), `${old}: whose plays are drawn`);
    }
    if (!back) return;
    await t.page.goBack({ waitUntil: 'networkidle2' });
    await until(async () => (await t.here()) === '/licenses', `Back from ${old} to be the licences`);
  };
  // A word in the place of an id is nobody's: it harms nothing, and the page says it found no plays.
  const word = async (t) => {
    await t.page.goto('about:blank'); t.asked.length = 0;
    await visit(t, '/activity?days=0&user_id=banana'); quiet(t, 'a word for a person');
    await until(() => t.page.$('main .fui-empty'), 'the page to say no play matches');
    eq(await t.page.$$eval('main table tbody tr', (r) => r.length), 0, 'plays drawn for a person who is a word');
    assert(t.asked.some((a) => a.startsWith('/api/activity?') && a.includes('user_id=1:banana')), `the word was asked for otherwise than as the first server's: ${t.asked.filter((a) => a.includes('banana')).join(' ')}`);
  };
  await onSeveral(5, [...rewritten, ...untouched, word], (t, item) => (typeof item === 'function' ? item(t) : one(t, item)));
});

await journey('ids: every link a page draws to a person, a title, a library or somebody credited names them with their server, the colon a colon, in both layouts', async () => {
  const ids = await realIds();
  // What a link's id may look like: a server, a colon, and nothing that is an escape. (A stand-in of an imported title has
  // colons of its own, `1:plex:12`; none of them is written %3A either.)
  const LINK = /^\/(users|items|libraries|people)\/([^/?#]+)/;
  const pages = (layout) => {
    const seen = { kinds: new Set(), links: 0 };
    return [seen, async (t, route) => {
      t.asked.length = 0;
      await visit(t, route); quiet(t, `${layout} ${route}`);
      const hrefs = await t.page.$$eval('a[href]', (as) => as.map((a) => a.getAttribute('href')));
      const ours = hrefs.map((h) => [h, LINK.exec(h)]).filter(([, m]) => m);
      eq(ours.filter(([, m]) => !/^[1-9]\d*:[^%]+$/.test(m[2])).map(([h]) => h).slice(0, 5), [], `${layout} ${short(route)}: links that name an id without its server, or with its colon escaped`);
      assert(ours.length, `${layout} ${short(route)} draws no link to a person, a title, a library or anybody credited: nothing looked at`);
      for (const [, m] of ours) seen.kinds.add(m[1]);
      seen.links += ours.length;
      eq(t.asked.filter((a) => /\/(users|items|libraries|people|img\/(item|user|person))\/[0-9a-f]{32}/.test(a)).slice(0, 3), [], `${layout} ${short(route)}: asked of the API without its server`);
    }];
  };
  const [ours, look] = pages('FinStats'), [simple, lookSimply] = pages('Simple');
  await Promise.all([
    onSeveral(3, ['/', '/activity?days=0', `/users/${ids.user}?days=0`, '/users', '/libraries', `/libraries/${ids.library}?days=0`, `/libraries/${ids.library}/titles`, `/items/${ids.title}?days=0`, '/people', `/people/${ids.person}?days=0`, '/together?days=0', '/playback?days=0'], look),
    onSeveral(2, ['/', '/history', '/users', `/users/${ids.user}`, '/libraries', `/libraries/${ids.library}`, `/items/${ids.title}`], lookSimply, { simple: true }),
  ]);
  eq([...ours.kinds].sort(), ['items', 'libraries', 'people', 'users'], 'the kinds of link looked at');
  for (const kind of ['items', 'libraries', 'users']) assert(simple.kinds.has(kind), `Simple mode drew no link to ${kind}: ${[...simple.kinds]}`);
  return `${ours.links} links, ${simple.links} in Simple mode`;
});

await journey('ids: nonsense where an id belongs harms nothing: no server, another server, two servers, markup and a way out of the path are each no such page, said plainly', async () => {
  const ids = await realIds();
  const theirs = bareOf(ids.user);
  // What only these addresses provoke: the API saying 404 to the page's own questions about nobody.
  const notFound = /^404 \/api\//;
  const cases = [
    // [the address, where it ends, what the page says, what it is headed]
    ['/users/1:', '/users/1:', 'User not found', 'User'],
    [`/users/2:${theirs}`, `/users/2:${theirs}`, 'User not found', 'User'],                       // another server's: not this one's person under another number
    [`/users/2:${theirs}/timeline`, `/users/2:${theirs}/timeline`, 'User not found', 'Timeline'],
    [`/users/1:1:${theirs}`, `/users/1:1:${theirs}`, 'User not found', 'User'],
    [`/users/0:${theirs}`, `/users/1:0:${theirs}`, 'User not found', 'User'],                       // no server is numbered 0: read as an id, of nobody
    [`/libraries/2:${bareOf(ids.library)}`, `/libraries/2:${bareOf(ids.library)}`, 'Library not found', 'Library'],
    [`/items/2:${bareOf(ids.title)}`, `/items/2:${bareOf(ids.title)}`, 'not found', null],
    [`/people/2:${bareOf(ids.person)}`, `/people/2:${bareOf(ids.person)}`, 'Person not found', null],
    ['/users/%3Cscript%3Ewindow.__x%3D1%3B%3Cscript%3E', '/users/1:%3Cscript%3Ewindow.__x%3D1%3B%3Cscript%3E', 'User not found', 'User'],
    ['/users/%3Cimg%20src%3Dx%20onerror%3Dwindow.__x%3D1%3E', '/users/1:%3Cimg%20src%3Dx%20onerror%3Dwindow.__x%3D1%3E', 'User not found', 'User'],
    ['/items/..%2F..%2Fapi%2Fstatus', '/items/..%2F..%2Fapi%2Fstatus', 'nothing at this address', 'Page not found'],
    ['/items/1:..%2F..%2Fapi%2Fstatus', '/items/1:..%2F..%2Fapi%2Fstatus', 'nothing at this address', 'Page not found'],
    [`/users/${theirs}%2Ftimeline`, `/users/${theirs}%2Ftimeline`, 'nothing at this address', 'Page not found'],
  ];
  await onSeveral(4, cases, async (t, [route, ends, says, headed]) => {
    await t.page.goto('about:blank'); t.asked.length = 0;
    await visit(t, route);
    const text = await until(() => t.page.evaluate((says) => { const m = document.querySelector('#content') || document.querySelector('main'); return m && m.innerText.toLowerCase().includes(says.toLowerCase()) ? m.innerText : false; }, says), `${route} to say “${says}”`)
      .catch(async (e) => { throw new Error(`${e.message}; it says: ${(await t.page.evaluate(() => document.querySelector('main')?.innerText || '')).slice(0, 200)}`); });
    quiet(t, route, notFound);
    eq(await t.here(), ends, `${route}: the address`);
    if (headed) eq(await t.page.evaluate(() => (document.querySelector('#content') || document.querySelector('main')).querySelector('h1')?.textContent.trim()), headed, `${route}: its heading`);
    // Not the person of this server under another number, and nothing of the address drawn as markup.
    assert(!route.startsWith('/users/') || !text.includes(ids.userName), `${route} shows ${ids.userName}`);
    eq(await t.page.evaluate(() => [window.__x === undefined, document.querySelectorAll('#content script, #content img[src="x"], main img[src="x"]').length]), [true, 0], `${route}: something of the address ran or was drawn as markup`);
    eq((await t.steps()).filter(([how]) => how === 'pushState'), [], `${route}: entries added to the history`);
    eq(t.asked.filter((a) => a.includes('..') || /^\/api\/status\/|\/api\/users\/[^/?]*\/timeline\/|\/api\/api\//.test(a)), [], `${route}: asked of the API through the address`);
  });
  // The person of this server is not reachable under another number through the API either.
  for (const path of [`/api/users/2:${theirs}?days=0`, `/api/users/2%3A${theirs}/timeline`, `/api/items/2:${bareOf(ids.title)}`, `/api/libraries/2:${bareOf(ids.library)}`, `/api/people/2:${bareOf(ids.person)}`]) eq((await call(path)).status, 404, path);
  eq((await call(`/api/activity?days=0&user_id=2:${theirs}`)).json.rows.length, 0, 'plays of this server answered for another');
});
if (mine(at)) section('Journeys, continued');
await journey('two permission switches flipped before the first has saved both stay as they were left', async () => {
  // 2.0.3: each switch sent its row's permissions as they were before any reply, so the second PUT
  // undid the first: a permission taken away quickly after another stayed granted.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  const uid = process.env.USER_ID;
  const perms = async () => (await call('/api/permissions')).json.users.find((u) => u.id === uid).permissions.slice().sort();
  const before = await perms();
  try {
    await visit(s, '/settings/access'); await s.page.waitForSelector(`[id="perm-r-${uid}"]`);   // an id holds a colon since 2.5.0, which a # selector reads as a pseudo-class
    const flip = (keys) => s.page.evaluate((uid, keys) => {
      const row = document.getElementById('perm-r-' + uid).closest('tr');
      const sws = [...row.querySelectorAll('[role=switch]')];
      for (const k of keys) sws.find((b) => (b.getAttribute('aria-labelledby') || '').includes('perm-h-' + k + ' ')).click();
    }, uid, keys);
    const off = (await call('/api/permissions')).json.available.map((p) => p.key).filter((k) => !before.includes(k) && k !== 'sign_in').slice(0, 2);
    assert(off.length === 2, 'two permissions the viewer lacks');
    await flip(off);
    await wait(800); // both saves answered: the row says Saved twice by now
    eq(await perms(), [...before, ...off].sort(), 'granted together');
    await flip(off);
    await wait(800);
    eq(await perms(), before, 'taken away together');
  } finally { await call(`/api/permissions/users/${uid}`, { method: 'PUT', body: { permissions: before } }); await s.close(); }
});
await journey('a chart’s Table view sorts dates, weekdays and positions by when, not by their letters', async () => {
  // 2.0.3: "Dec 31, 2025" sorted after "Aug 30, 2026", Fri before Mon, and "30:00" after "2:00:00".
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900, null, { harness: true });
  try {
    await s.page.goto(BASE + '/login', { waitUntil: 'networkidle2' });
    const got = await s.page.evaluate(async () => {
      const { h, render, ColumnsTable, HeatmapTable, RetentionTable } = await import('/assets/js/qa.js');
      // Sorted ascending by the first column, as one click on its header does.
      const firstColumn = async (type, props) => {
        const { box, remove } = render(h(type, props));
        const th = () => box.querySelector('thead th'), t0 = performance.now(); (th().querySelector('button') || th()).click();
        while (!/^(a|de)scending$/.test(th().getAttribute('aria-sort')) && performance.now() - t0 < 2000) await new Promise((r) => setTimeout(r, 10));
        const out = [th().getAttribute('aria-sort'), ...[...box.querySelectorAll('tbody tr')].map((r) => r.cells[0].textContent.trim())]; remove(); return out;
      };
      const day = (date) => ({ date, plays: 1, watch_s: 60 });
      return {
        dates: await firstColumn(ColumnsTable, { daily: [day('2025-12-31'), day('2026-08-30'), day('2026-01-15')] }),
        days: await firstColumn(HeatmapTable, { data: { plays: [] } }),
        clock: await firstColumn(RetentionTable, { runtime_s: 7200, bucket_s: 1800, curve: [1, 0.9, 0.8, 0.7, 0.6] }),
      };
    });
    // A column of moments sorts newest first on the first click, like every number column: in time order either way.
    const inOrder = ([sorted, ...got], order) => { assert(/^(a|de)scending$/.test(sorted), `one click did not sort it: ${sorted}`); eq(got.join(' | '), (got[0] === order[0] ? order : [...order].reverse()).join(' | ')); };
    inOrder(got.dates, ['Dec 31, 2025', 'Jan 15, 2026', 'Aug 30, 2026'].map((t) => got.dates.find((d) => Date.parse(d) === Date.parse(t))));
    inOrder(got.days, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    inOrder(got.clock, ['0:00', '30:00', '1:00:00', '1:30:00']);
  } finally { await s.close(); }
});
await journey('in a German or Norwegian browser a table still reads 1,204 as twelve hundred', async () => {
  // 2.0.3: tables.js read cells with the browser's separators, while num() prints every number in en-US:
  // in de-DE "1,204" sorted as 1.204 and "12,345,678" as text.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900, null, { harness: true });
  try {
    const cdp = await s.page.createCDPSession();
    await cdp.send('Emulation.setLocaleOverride', { locale: 'de-DE' });
    await s.page.goto(BASE + '/login', { waitUntil: 'networkidle2' });
    const got = await s.page.evaluate(async () => {
      const { textValue } = await import('/assets/js/qa.js');
      return [new Intl.NumberFormat().format(1234.5), textValue('1,204'), textValue('12,345,678'), textValue('42.5%'), textValue('3 of 1,204')];
    });
    eq(got, ['1.234,5', 1204, 12345678, 42.5, 3]);
  } finally { await s.close(); }
});
// 2.3.0: the live channel. A page that shows what changes on its own listens on one socket instead of asking every few
// seconds, and falls back to asking, at the same intervals, whenever the socket is not there.
const LIVE_POLLS = /\/api\/(now-playing|summary|downloads)(\?|$)/;
const countPolls = (page) => { const seen = []; page.on('request', (r) => { const m = r.url().match(LIVE_POLLS); if (m) seen.push(m[1]); }); return seen; };
await journey('the dashboard and Pipeline listen instead of asking: eleven seconds ask for now playing, the summary and downloads not once', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    for (const route of ['/', '/pipeline?tab=downloads']) {
      await visit(s, route);
      if (route === '/') await until(() => s.page.$('.np-grid, .np-empty'), 'now playing drawn');
      await wait(1500); // the page's own first GETs, and the socket's first frames
      const polls = countPolls(s.page);
      await wait(11000);
      eq(polls, [], `${route}: requests a poll would make`);
    }
    assert(!s.problems.length, s.problems.join('\n'));
  } finally { await s.close(); }
});
await journey('a page left by a full load gives its socket back: four tabs of one person loading page after page are never refused', async () => {
  // A page kept in the back/forward cache (Chrome keeps about six a tab) kept its socket open with it, so a few tabs of
  // one person reached the twenty seats and the next page was refused one.
  const tabs = await Promise.all([0, 1, 2, 3].map(() => open(process.env.USER_TOKEN, 1440, 900)));
  try {
    const failed = [];
    for (const s of tabs) s.page.on('console', (m) => { if (/WebSocket connection .* failed/.test(m.text())) failed.push(m.text()); });
    await Promise.all(tabs.map(async (s) => { for (let i = 0; i < 9; i++) await s.page.goto(BASE + (i % 2 ? '/libraries' : '/'), { waitUntil: 'networkidle2' }); }));
    eq(failed.length, 0, 'sockets refused');
  } finally { await Promise.all(tabs.map((s) => s.close())); }
});
await journey('a tab whose seat went to a newer one polls, and does not take a seat back at its next page', async () => {
  // Closed with 4429 it did not reconnect by itself, but the next page it opened asked for a socket again, took the
  // oldest seat of the same person, and that tab did the same at its next page: tabs evicting each other for ever.
  const { default: WS } = await import('ws');
  const s = await open(process.env.USER_TOKEN, 1440, 900);
  const held = [];
  try {
    await s.page.evaluateOnNewDocument(() => {
      const Real = window.WebSocket;
      window.__opened = 0; window.__closes = [];
      window.WebSocket = class extends Real { constructor(...a) { super(...a); window.__opened++; this.addEventListener('close', (e) => window.__closes.push(e.code)); } };
    });
    await visit(s, '/');
    await until(() => s.page.evaluate(() => window.__opened >= 1), 'the page opened no socket');
    await wait(1500);
    const ws = BASE.replace(/^http/, 'ws') + '/api/live';
    for (let i = 0; i < 20; i++) {
      const c = new WS(ws, { headers: { Cookie: `finstats_session=${process.env.USER_TOKEN}`, Origin: BASE } });
      held.push(c);
      await new Promise((r) => { c.on('open', r); c.on('error', r); });
    }
    await until(() => s.page.evaluate(() => window.__closes.includes(4429)), 'the page’s socket was not the one let go');
    const opened = await s.page.evaluate(() => window.__opened);
    for (const href of ['/libraries', '/', '/libraries', '/']) {
      await s.page.evaluate((h) => document.querySelector(`a[href="${h}"]`).click(), href);
      await wait(700);
    }
    eq(await s.page.evaluate(() => window.__opened), opened, 'the tab asked for a socket again');
    eq(held.filter((c) => c.readyState !== WS.OPEN).length, 0, 'a newer tab was let go for it');
  } finally { for (const c of held) c.terminate(); await s.close(); }
});
await journey('a tab says its own language with every request and its socket, so another tab choosing another one changes nothing here', async () => {
  // The cookie is every tab's; the server preferred it, so a tab still in Bokmål heard German once another tab chose it.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900, 'nb-NO');
  try {
    const sent = [];
    // What the page's code asks (a picture or a download the browser fetches by itself carries the cookie instead).
    s.page.on('request', (r) => { if (r.url().includes('/api/') && ['fetch', 'xhr'].includes(r.resourceType())) sent.push([r.url(), r.headers()['x-finstats-language'] || null]); });
    const cdp = await s.page.createCDPSession(); await cdp.send('Network.enable');
    const opened = []; cdp.on('Network.webSocketCreated', (e) => opened.push(e.url));
    await visit(s, '/');
    await until(() => s.page.$('.np-grid, .np-empty'), 'now playing drawn');
    await wait(1500);
    const asks = sent.filter(([u]) => !u.includes('/api/live'));
    assert(asks.length > 0, 'the dashboard asked nothing');
    eq(asks.filter(([, l]) => l !== 'nb-NO').map(([u]) => u), [], 'requests without the tab’s language');
    eq(opened.length > 0 && opened.every((u) => new URL(u).searchParams.get('lang') === 'nb-NO'), true, `the socket’s address: ${JSON.stringify(opened)}`);
  } finally { await s.close(); }
});
await journey('with WebSocket blocked the dashboard asks as it always did, and once the socket can open it stops asking', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    // A proxy that refuses the upgrade: every socket errors and closes, until the test lets real ones through.
    await s.page.evaluateOnNewDocument(() => {
      const Real = window.WebSocket;
      window.__blockSockets = true;
      window.WebSocket = function (url, protocols) {
        if (!window.__blockSockets) return new Real(url, protocols);
        const fake = new EventTarget();
        Object.assign(fake, { readyState: 0, send() {}, close() {} });
        setTimeout(() => { fake.readyState = 3; fake.dispatchEvent(new Event('error')); const c = new Event('close'); c.code = 1006; fake.dispatchEvent(c); fake.onerror?.(new Event('error')); fake.onclose?.(c); }, 50);
        return fake;
      };
      window.WebSocket.OPEN = 1;
    });
    const polls = countPolls(s.page);
    await visit(s, '/');
    await until(() => s.page.$('.np-grid .np, .np-empty'), 'now playing drawn without a socket');
    await wait(11000);
    const now = polls.filter((x) => x === 'now-playing').length, sum = polls.filter((x) => x === 'summary').length;
    assert(now >= 3 && sum >= 2, `asked in about 12 s without a socket: now playing ${now} times, the summary ${sum}`);
    await s.page.evaluate(() => { window.__blockSockets = false; });
    await wait(17000); // the longest the reconnect waits between tries (15 s), and a little
    const after = polls.length;
    await wait(11000);
    eq(polls.slice(after), [], 'still asking once the socket could open');
    assert(!s.problems.length, s.problems.join('\n'));
  } finally { await s.close(); }
});
await journey('a socket that died without closing is noticed: the page asks whether it carries, and polls when it does not', async () => {
  // A laptop woken or a proxy that dropped the connection closes nothing on the page's side, and a quiet server pushes
  // nothing: the dashboard kept showing what it last heard. Here the socket stays open and simply stops carrying.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await s.page.evaluateOnNewDocument(() => {
      const Real = window.WebSocket;
      window.__muted = false;
      class Muted extends Real {
        set onmessage(h) { super.onmessage = (e) => { if (!window.__muted) h(e); }; }
        get onmessage() { return super.onmessage; }
        send(d) { if (!window.__muted) super.send(d); }
      }
      window.WebSocket = Muted;
    });
    await visit(s, '/');
    await until(() => s.page.$('.np-grid .np, .np-empty'), 'now playing drawn');
    await wait(2000);
    const polls = countPolls(s.page);
    await s.page.evaluate(() => { window.__muted = true; document.dispatchEvent(new Event('visibilitychange')); });
    await wait(13000); // the ten seconds a ping is given, and the poll's first turn
    assert(polls.includes('now-playing'), `the page never noticed its socket was dead: ${polls.join(', ') || 'no polls'}`);
    assert(!s.problems.length, s.problems.join('\n'));
  } finally { await s.close(); }
});
await journey('the status bar keeps saying FinStats is unreachable while it is, and the half-minute that ages "synced" does not paint it healthy again', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await s.page.evaluateOnNewDocument(() => {
      // No socket, so the bar asks; and its half-minute ageing every second, so the test need not wait it out.
      window.WebSocket = function () {
        const fake = new EventTarget();
        Object.assign(fake, { readyState: 0, send() {}, close() {} });
        setTimeout(() => { fake.readyState = 3; const c = new Event('close'); c.code = 1006; fake.onclose?.(c); }, 50);
        return fake;
      };
      window.WebSocket.OPEN = 1;
      const every = window.setInterval;
      window.setInterval = (fn, ms, ...rest) => every(fn, ms === 30000 ? 1000 : ms, ...rest);
    });
    await visit(s, '/');
    const said = () => s.page.$eval('.statusbar .sb-item.sb-link', (e) => e.textContent.trim());
    await until(async () => /streaming|offline/.test(await said()), 'the status bar painted');
    await s.page.setRequestInterception(true);
    s.page.on('request', (r) => (r.url().includes('/api/summary') ? r.respond({ status: 503, contentType: 'text/plain', body: 'down' }) : r.continue()));
    await until(async () => (await said()) === 'FinStats unreachable', 'the bar never said FinStats is unreachable', 15000);
    await wait(2500); // the ageing tick, twice
    eq(await said(), 'FinStats unreachable', 'the bar went back to the last good answer while FinStats was still down');
    eq(await s.page.$eval('.statusbar .sb-dot', (e) => e.className), 'sb-dot bad');
  } finally { await s.close(); }
});
const press = (p, scope, text) => p.evaluate((sel, t) => [...document.querySelectorAll(sel)].find((b) => b.textContent.trim() === t).click(), scope, text);
// ---- API keys: the steps of making one, as a person takes them (Settings → API and MCP)
// A dialog takes the focus a frame after it opens. Answered within that frame, which only a script does, it took it back from
// what the answer drew once it had closed: so it is answered when it has the focus, as a person finds it.
const keyQuestion = (p) => until(() => p.evaluate(() => !!document.querySelector('.fui-modal .fui-modal__body button') && !!document.activeElement.closest('.fui-modal')), 'the question, with the focus in it');
const keyRow = (p, name) => p.evaluate((n) => { const r = [...document.querySelectorAll('.key-item')].find((x) => x.querySelector('.key-item__name a').textContent === n); return r ? r.innerText : null; }, name);
/** Every page a step opens is drawn by the router: the step is there when its heading is, and has the focus. */
const keyStep = (p, sel, what) => until(() => p.evaluate((q) => { const el = document.querySelector(q), at = document.activeElement; return !!el && at && (at.closest('.key-stage, #key-fresh') !== null); }, sel), what);
async function toKeyForm(p, template) {
  await p.evaluate(() => document.querySelector('#key-new a').click());
  await keyStep(p, '.key-templates', 'what to start from');
  await p.click(`[data-template="${template}"]`);
  await keyStep(p, '#key-form', 'the form');
}
const keyForward = async (p) => { await p.click('#key-form button[type=submit]'); await keyStep(p, '.key-full', 'the summary'); };
const keySave = async (p) => p.evaluate(() => document.querySelector('.key-form__end .fui-button--primary').click());
/** What the card with the new key says, whole: it moves in, and innerText leaves out what is not yet shown. */
const freshKey = (p) => until(() => p.$eval('#key-fresh', (e) => e.textContent).catch(() => ''), 'the new key');
async function makeKey(p, { template, name }) {
  await toKeyForm(p, template);
  await p.type('#key-name', name);
  await keyForward(p); await keySave(p);
  return freshKey(p);
}
const secretIn = (text) => (/fs_[0-9a-f]{64}/.exec(text) || [])[0];
const withKey = async (key, path) => (await call(path, { as: null, headers: { Authorization: `Bearer ${key}` }, origin: false })).status;
/** Choose from a key's menu (Edit, Roll…, Revoke…). */
async function keyMenu(p, name, item) {
  // The menu before this one folds away for a moment, with the items of a list that may be gone.
  await until(async () => !(await p.$('[role=menuitem]')), 'the last menu to fold away');
  await p.evaluate((n) => [...document.querySelectorAll('.key-item')].find((x) => x.querySelector('.key-item__name a').textContent === n).querySelector('.fui-dropdown-menu').click(), name);
  await until(() => p.$('[role=menuitem]'), 'the key’s menu');
  await press(p, '[role=menuitem]', item);
}
/** Each row of the form: the permission chosen, and how far it goes. */
const permissionRows = (p) => p.$$eval('.key-row', (rs) => rs.map((r) => [r.querySelector('.key-row__what').value, (r.querySelector('.key-row__level').selectedOptions[0] || {}).textContent]));
await journey('an answer asked for before the live channel spoke is not painted over what it said: now playing stays as pushed, and the downloads are not left busy', async () => {
  // The push is the newer word, and a server that pushes only on change may not speak again all evening: an answer that
  // was already on its way, painted after it, stayed (a play that had ended kept its card).
  const real = (await call('/api/now-playing')).json;
  assert(real.sessions.length, 'nothing is playing, so this proves nothing');
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await s.page.setRequestInterception(true);
    s.page.on('request', (r) => {
      const u = r.url();
      if (u.includes('/api/now-playing')) return void setTimeout(() => r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...real, sessions: [] }) }).catch(() => {}), 3000);
      if (u.includes('/api/downloads')) return void setTimeout(() => r.continue().catch(() => {}), 3000);
      r.continue();
    });
    await s.page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    const cards = () => s.page.$$eval('.np-grid .np', (c) => c.length);
    await until(async () => (await cards()) === real.sessions.length, 'the pushed list drawn');
    await wait(4500); // the older answer lands at three seconds
    eq(await cards(), real.sessions.length, 'the older answer was painted over the pushed one');
    eq(await s.page.$$eval('.dl-card [aria-busy="true"]', (b) => b.length), 0, 'the downloads were left marked busy');
  } finally { await s.close(); }
});
await journey('Activity → Recently deleted: a restore that fails says so and gives its button back', async () => {
  const id = sql('select id from visible_playbacks where active = 0 order by ended_at desc limit 1');
  eq((await call(`/api/activity/${id}`, { method: 'PUT', body: { deleted: true } })).status, 200);
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await s.page.setRequestInterception(true);
    s.page.on('request', (r) => (r.method() === 'PUT' && r.url().endsWith(`/api/activity/${id}`) ? r.respond({ status: 503, contentType: 'application/json', body: '{"error":"FinStats is busy"}' }) : r.continue()));
    await visit(s, '/activity?deleted=1');
    const button = () => s.page.$('main table.trash tbody tr button');
    await (await until(button, 'a play in Recently deleted')).click();
    await until(() => s.page.evaluate(() => [...document.querySelectorAll('.fui-toast')].some((t) => /Couldn’t restore/.test(t.textContent))), 'the failure to be said');
    eq(await s.page.$eval('main table.trash tbody tr button', (b) => [b.disabled, b.textContent.trim()]), [false, 'Restore'], 'the button stayed busy');
  } finally {
    await s.close();
    await call(`/api/activity/${id}`, { method: 'PUT', body: { deleted: false } });
  }
});
await journey('server → Capacity: the words fit what was found (a scan longer than its interval, a disk too new to have a pace, nothing played), and a failed Bring back says so', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  const now = Math.floor(Date.now() / 1000);
  const answer = { computed_at: now, recent_days: 90, window_months: 6, free_space_reported: true, busiest: [], recent: null, growth: [],
    disks: [{ folders: ['/media/new'], libraries: ['New films'], free_bytes: 1e12, used_bytes: 1e9, added_per_month: 0, months_left: null, window_months: 1.2, young: true }],
    findings: [{ key: 'capacity:scan_busy', kind: 'scan_busy', title: 'Jellyfin’s library scan runs for a large share of the time', found_at: now - 60, dismissed: true, dismissed_at: now - 30, dismissed_by: 'admin', note: null,
      evidence: { interval_s: 3600, last_duration_s: 7200, duty_pct: 200, items: 12 } }] };
  try {
    await s.page.setRequestInterception(true);
    s.page.on('request', (r) => {
      if (r.url().includes('/api/server/capacity')) return r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
      if (r.url().includes('/api/library/health/undismiss')) return r.respond({ status: 403, contentType: 'application/json', body: '{"error":"Not allowed"}' });
      r.continue();
    });
    await visit(s, '/server/capacity');
    const text = await until(() => s.page.evaluate(() => document.querySelector('main').innerText).then((t) => t.includes('Worth a look') && t), 'the page');
    assert(!/200%/.test(text), 'a scan that takes twice its interval is said to run 200% of the time');
    assert(!/Nothing played in the last 90 days/.test(await s.page.$eval('#capacity-busiest .fui-stat-tile', (t) => t.innerText)), 'the all-time tile speaks of 90 days');
    assert(!/Added a month/.test(await s.page.$eval('.capacity-disk', (d) => d.innerText)), 'a disk with no pace yet shows one of 0 B');
    await press(s.page, 'main button', 'Bring back');
    await until(() => s.page.evaluate(() => [...document.querySelectorAll('.fui-toast')].some((t) => /Not allowed/.test(t.textContent))), 'the failure to be said');
    eq(await s.page.evaluate(() => [...document.querySelectorAll('main button')].some((b) => b.textContent.trim() === 'Bring back' && !b.disabled)), true, 'the button stayed busy');
  } finally { await s.close(); }
});
await journey('server → Capacity without free space: each library’s month is its own pace, and one still filling has none', async () => {
  // The page divided what each library added by six months, whatever window it was measured over: 12 TB indexed last
  // month read as 2 TB a month of growth.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  const now = Math.floor(Date.now() / 1000);
  const answer = { computed_at: now, recent_days: 90, window_months: 6, free_space_reported: false, busiest: [], recent: null, disks: [], findings: [],
    growth: [{ library: 'Films', added_bytes: 3e9, added_per_month: 1.5e9, window_months: 2, young: false },
      { library: 'New films', added_bytes: 0, added_per_month: 0, window_months: 0, young: true }] };
  try {
    await s.page.setRequestInterception(true);
    s.page.on('request', (r) => (r.url().includes('/api/server/capacity') ? r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) }) : r.continue()));
    await visit(s, '/server/capacity');
    const rows = await until(() => s.page.$$eval('#capacity-disks tbody tr', (trs) => trs.map((tr) => [...tr.cells].map((c) => c.innerText.trim()))).then((r) => r.length && r), 'the growth table');
    eq(rows.map((r) => [r[0], r[2]]), [['Films', '1.4 GB'], ['New films', '–']]);
  } finally { await s.close(); }
});
await journey('server → Library health: a failed Bring back says so and gives its button back', async () => {
  const key = (await call('/api/library/health/findings')).json.items[0].key;
  eq((await call('/api/library/health/dismiss', { method: 'POST', body: { key, note: 'QA' } })).status, 200);
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await s.page.setRequestInterception(true);
    s.page.on('request', (r) => (r.url().includes('/api/library/health/undismiss') ? r.respond({ status: 403, contentType: 'application/json', body: '{"error":"Not allowed"}' }) : r.continue()));
    await visit(s, '/server/health?dismissed=1');
    await until(() => s.page.evaluate(() => [...document.querySelectorAll('main button')].some((b) => b.textContent.trim() === 'Bring back')), 'a finding set aside');
    await press(s.page, 'main button', 'Bring back');
    await until(() => s.page.evaluate(() => [...document.querySelectorAll('.fui-toast')].some((t) => /Not allowed/.test(t.textContent))), 'the failure to be said');
    eq(await s.page.evaluate(() => [...document.querySelectorAll('main button')].filter((b) => b.textContent.trim() === 'Bring back').every((b) => !b.disabled)), true, 'the button stayed busy');
  } finally {
    await s.close();
    await call('/api/library/health/undismiss', { method: 'POST', body: { key } });
  }
});
await journey('security: a failed Reopen says so and gives its button back', async () => {
  const id = (await call('/api/security/alerts')).json.rows[0].id;
  eq((await call(`/api/security/alerts/${id}/resolve`, { method: 'POST', body: { note: 'QA: refused reopen' } })).status, 200);
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await s.page.setRequestInterception(true);
    s.page.on('request', (r) => (r.url().includes(`/api/security/alerts/${id}/reopen`) ? r.respond({ status: 403, contentType: 'application/json', body: '{"error":"Not allowed"}' }) : r.continue()));
    await visit(s, '/security?days=0&alerts=resolved');
    await until(() => s.page.evaluate(() => [...document.querySelectorAll('.alert-row.is-resolved')].some((r) => r.innerText.includes('QA: refused reopen'))), 'the resolved alert');
    await s.page.evaluate(() => [...[...document.querySelectorAll('.alert-row.is-resolved')].find((r) => r.innerText.includes('QA: refused reopen')).querySelectorAll('button')].find((b) => b.textContent.trim() === 'Reopen').click());
    await until(() => s.page.evaluate(() => [...document.querySelectorAll('.fui-toast')].some((t) => /Not allowed/.test(t.textContent))), 'the failure to be said');
    eq(await s.page.evaluate(() => { const b = [...[...document.querySelectorAll('.alert-row.is-resolved')].find((r) => r.innerText.includes('QA: refused reopen')).querySelectorAll('button')].find((x) => /Reopen/.test(x.textContent)); return b && !b.disabled && b.textContent.trim(); }), 'Reopen', 'the button stayed busy');
  } finally {
    await s.close();
    await call(`/api/security/alerts/${id}/reopen`, { method: 'POST' });
  }
});
await journey('a public address saved under Notifications is the one a calendar key is made with, without a reload', async () => {
  const before = (await call('/api/settings')).json.public_url || '';
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  let made = null;
  try {
    await visit(s, '/settings/notifications');
    const field = await until(() => s.page.$('#notify-public-url'), 'the address field');
    await field.evaluate((i) => { i.value = ''; });
    await field.type('https://stats.example.test');
    await press(s.page, '.notify-public button', 'Save');
    await until(async () => (await call('/api/settings')).json.public_url === 'https://stats.example.test', 'the address saved');
    // The page learns it was saved when its own request answers, a moment after the server has it: as a person would, wait for Save.
    await until(() => s.page.$eval('.notify-public button', (b) => !b.hasAttribute('aria-busy')), 'Save finished');
    await s.page.evaluate(() => [...document.querySelectorAll('a')].find((a) => a.getAttribute('href') === '/settings/keys').click());
    await until(() => s.page.$('#keys'), 'the API keys section');
    const asked = s.page.waitForResponse((r) => r.url().endsWith('/api/keys') && r.request().method() === 'POST');
    const said = await makeKey(s.page, { template: 'calendar', name: 'QA calendar' });
    made = (await (await asked).json()).id;
    assert(said.includes('https://stats.example.test/api/calendar.ics?key='), `the feed address is not FinStats' own: ${said}`);
  } finally {
    await s.close();
    if (made) await call(`/api/keys/${made}`, { method: 'DELETE' });
    await call('/api/settings', { method: 'PUT', body: { public_url: before } });
  }
});
await journey('API keys: a key that runs out in thirty days says so, rather than "just now"', async () => {
  const made = await mint('QA expiring', { permissions: ['activity:read'], expires_at: Math.floor(Date.now() / 1000) + 30 * 86400 + 60 });
  eq(made.status, 201, made.text);
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await visit(s, '/settings/keys');
    const said = await until(() => keyRow(s.page, 'QA expiring'), 'the key’s row');
    assert(/Expires in 30 days/.test(said) && /Activity: Read/.test(said) && /Only your own data/.test(said) && /Never used/.test(said), `what its row says: ${said}`);
  } finally { await s.close(); await call(`/api/keys/${made.json.id}`, { method: 'DELETE' }); }
});
await journey('security: a page past the last of the alerts steps back to the last one, rather than saying nothing needs a look', async () => {
  // Resolving the only alert of a later page left that page empty, with no pager to leave it by.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await visit(s, '/security?days=0&page=50');
    await until(() => s.page.$('.alert-row'), 'the alerts of the last page');
  } finally { await s.close(); }
});
await journey('a dialog goes with its page: Back from a play’s details shows the page before, with nothing over it and the page scrolling', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await visit(s, '/');
    await s.page.evaluate(() => document.querySelector('main a[href^="/activity"]').click());
    await until(() => s.page.$('main table tbody tr'), 'Activity, reached from the dashboard');
    await s.page.evaluate(() => document.querySelector('main table tbody tr').click());
    await s.page.waitForSelector('[role="dialog"] .play-modal', { timeout: 8000 });
    await s.page.goBack();
    await until(async () => new URL(s.page.url()).pathname === '/', 'Back to the dashboard');
    await wait(400);
    eq(await s.page.$$eval('.fui-modal__overlay', (o) => o.length), 0, 'the play’s dialog stayed over the dashboard');
    eq(await s.page.evaluate(() => document.documentElement.classList.contains('no-scroll')), false, 'the page behind cannot scroll');
  } finally { await s.close(); }
});
await journey('the watchlist from a context menu says so when it is refused', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    await s.page.setRequestInterception(true);
    s.page.on('request', (r) => (r.method() === 'POST' && r.url().endsWith('/api/me/watchlist') ? r.respond({ status: 409, contentType: 'application/json', body: '{"error":"Your watchlist is full"}' }) : r.continue()));
    await visit(s, '/');
    const listed = new Set((await call('/api/me/watchlist/keys')).json.entries.flatMap((e) => e.item_ids));
    const hrefs = await s.page.$$eval('.shelf a.shelf-card', (as) => as.map((a) => a.getAttribute('href')));
    const href = hrefs.find((h) => { const id = h.split('/').pop(); return !listed.has(id) && sql(`select type from items where id='${id}'`) === 'Movie'; });
    assert(href, 'no film on the shelf that is not on the watchlist already');
    await s.page.$eval(`.shelf a.shelf-card[href="${href}"]`, (a) => { a.scrollIntoView({ block: 'center' }); a.focus(); });
    await s.page.keyboard.down('Shift'); await s.page.keyboard.press('F10'); await s.page.keyboard.up('Shift');
    await until(() => s.page.evaluate(() => [...document.querySelectorAll('.fui-context-menu [role="menuitem"]')].some((e) => e.textContent.trim() === 'Add to watchlist')), 'the menu with the watchlist');
    await s.page.evaluate(() => [...document.querySelectorAll('.fui-context-menu [role="menuitem"]')].find((e) => e.textContent.trim() === 'Add to watchlist').click());
    await until(() => s.page.evaluate(() => [...document.querySelectorAll('.fui-toast')].some((t) => /watchlist is full/.test(t.textContent))), 'the refusal to be said');
  } finally { await s.close(); }
});
await journey('a page that was left is let go: going back and forth keeps no page alive behind the one on screen', async () => {
  // 2.2.0: FinMotion kept every part's stop() in one list that only grew, each holding the element it moved and so the
  // whole page around it, and the header's own scroll listener with it: about 2,600 nodes and 350 listeners more for
  // every visit to the dashboard, for as long as the tab stayed open. The soak caught it; this is the everyday gate's.
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
  try {
    const { page } = s;
    const cdp = await page.createCDPSession();
    await cdp.send('Performance.enable');
    const go = async (to) => {
      await page.evaluate((r) => { const a = document.createElement('a'); a.href = r; document.body.append(a); a.click(); a.remove(); }, to);
      await page.waitForNetworkIdle({ idleTime: 400, timeout: 15000 }).catch(() => {});
    };
    const kept = async () => {
      await wait(500);
      await cdp.send('HeapProfiler.collectGarbage');
      const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
      return { nodes: m.Nodes, listeners: m.JSEventListeners, drawn: await page.evaluate(() => document.getElementsByTagName('*').length) };
    };
    await page.goto(BASE + '/', { waitUntil: 'networkidle2' });
    // A page of each kind that draws the filters bar, which held its page through the window's scroll listener when the
    // page gave it no signal, and two that never did.
    const left = ['/changelog', '/activity', `/users/${ADMIN}`, `/items/${series}`, `/people/${sql('select person_id from item_people limit 1')}`, `/libraries/${sql('select id from libraries limit 1')}`];
    for (const to of left) { await go(to); await go('/'); }
    const before = await kept();
    for (const to of left) { await go(to); await go('/'); }
    const after = await kept();
    // What the browser still holds may differ by what is on screen, and by a little the engine keeps for itself; six
    // pages left behind would be ten thousand nodes.
    const grew = (after.nodes - after.drawn) - (before.nodes - before.drawn);
    assert(grew <= 1500, `${grew} more nodes held than drawn after six pages were left (${before.nodes} → ${after.nodes}, ${before.drawn} → ${after.drawn} on screen)`);
    assert(after.listeners - before.listeners <= 150, `listeners ${before.listeners} → ${after.listeners} after six pages were left`);
    return `${grew >= 0 ? '+' : ''}${grew} nodes, ${after.listeners - before.listeners >= 0 ? '+' : ''}${after.listeners - before.listeners} listeners`;
  } finally { await s.close(); }
});
if ([1, 2, 3].some(mine)) {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
  const h1 = () => page.$eval('h1.fui-page-header__title, h1', (e) => e.textContent.trim());
  await journey('dashboard → a title → a cast member → back with Esc', async () => {
    await visit(s, `/items/${series}?days=0`); const title = await h1();
    await page.click('.cast-person');
    await until(() => /\/people\//.test(page.url()), 'the person page to open');
    const who = await until(async () => { const nm = await h1(); return nm && nm !== title ? nm : false; }, 'the person\u2019s name');
    assert(who && who !== title);
    await page.keyboard.press('Escape');
    await until(async () => (await h1()) === title, 'Esc to return to the title');
  });
  await journey('timeline: a snake on a wide screen, older stops load by themselves, a library switches off, Esc returns to the profile', async () => {
    await visit(s, `/users/${ADMIN}/timeline`); eq(await page.$eval('.trail', (e) => e.style.getPropertyValue('--cols')), '3', 'columns at 1440');
    assert(await page.$('.trail-row.is-rev'), 'no row runs backwards'); const n = await page.$$eval('.stop', (e) => e.length);
    // The second row runs right to left: its first stop sits to the right of its second.
    const xs = await page.$$eval('.trail-row.is-rev:nth-child(2) > .stop', (e) => e.map((x) => x.getBoundingClientRect().left)); assert(xs[0] > xs[1], 'second row is not mirrored');
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    assert((await settled(() => page.$$eval('.stop', (e) => e.length))) > n, 'nothing older loaded');
    await page.evaluate(() => { window.scrollTo(0, 0); [...document.querySelectorAll('.fui-chip--toggle')].find((x) => x.textContent.includes('Shows')).click(); });
    await until(() => page.url().includes('libraries='), 'the library filter to reach the address');
    await until(async () => (await page.$$eval('.stop.is-episode', (e) => e.length)) === 0, 'the episodes to go when Shows is switched off');
    await page.keyboard.press('Escape');
    await until(() => new URL(page.url()).pathname === `/users/${ADMIN}`, 'Esc to return to the profile');
  });
  await journey('library make-up: the picker narrows it to one library or several, keeps the range, and a library page starts on its own', async () => {
    const title = () => page.$eval('.makeup-head .subsection-title', (e) => e.textContent.trim());
    const files = () => page.$eval('.makeup .fui-stat-tile__value', (e) => e.textContent.trim());
    const pick = async (i) => { if (!(await page.$('.makeup-head .fui-combobox__pop:not([hidden])'))) await page.click('.makeup-head .fui-combobox__button');
      await page.waitForSelector('.makeup-head .fui-combobox__option:nth-child(3)'); await page.click(`.makeup-head .fui-combobox__option:nth-child(${i + 1})`); };
    await visit(s, '/libraries?days=30'); await page.waitForSelector('.makeup .fui-stat-tile__value');
    eq(await title(), 'What your library is made of'); const everything = await files();
    await pick(1);
    await until(async () => page.url().includes('libraries=') && (await title()) === 'What this library is made of', 'one library to reach the address and the heading');
    await until(async () => (await files()) !== everything, 'the files to be counted for that library alone');
    await pick(2);
    await until(async () => /libraries=[^&]+%2C|libraries=[^&]+,/.test(page.url()) && (await title()) === 'What these libraries are made of', 'two libraries');
    assert(await page.$('.makeup-head .fui-combobox__pop:not([hidden])'), 'ticking a second library closed the list');
    assert(page.url().includes('days=30'), 'the picker dropped the range from the address: ' + page.url());
    await page.keyboard.press('Escape');
    await page.reload({ waitUntil: 'networkidle2' }); await page.waitForSelector('.makeup-head .subsection-title');
    eq(await title(), 'What these libraries are made of', 'a reload forgot the libraries picked');
    await pick(0);
    await until(async () => !page.url().includes('libraries=') && (await title()) === 'What your library is made of', 'All libraries to clear the address');
    await page.keyboard.press('Escape');
    const lib = sql('select id from libraries order by name limit 1');
    await visit(s, `/libraries/${lib}?days=0`); await page.waitForSelector('.makeup .fui-stat-tile__value');
    eq(await title(), 'What this library is made of'); assert(!page.url().includes('libraries='), 'its own library needs nothing in the address');
    await pick(0);
    await until(async () => page.url().includes('libraries=all') && (await title()) === 'What your library is made of', 'every library on a library page');
    await page.keyboard.press('Escape');
    await page.reload({ waitUntil: 'networkidle2' }); await page.waitForSelector('.makeup-head .subsection-title');
    eq(await title(), 'What your library is made of', 'a reload forgot every library');
  });
  await journey('date and time formats: chosen in Appearance, every timestamp is written in them, and the language’s way is back with none', async () => {
    const stamps = () => page.$$eval('main time, .content time, td', (els) => els.map((e) => e.textContent.trim()).filter(Boolean).join(' | '));
    await visit(s, '/settings/appearance');
    const reload = () => page.waitForNavigation({ waitUntil: 'networkidle2' });
    await Promise.all([reload(), page.select('#f-date_format', 'dd.mm.yyyy')]);
    eq(await page.$eval('#f-date_format', (e) => e.value), 'dd.mm.yyyy', 'the date format was not kept');
    eq(await page.$eval('#f-date_format option[value="mm/dd/yyyy"]', (e) => e.textContent), '01/31/2026', 'a choice reads as it would be written');
    eq(await page.$eval('#f-time_format option[value="h:mm a"]', (e) => e.textContent), '1:01 am – 11:59 pm');
    await Promise.all([reload(), page.select('#f-time_format', 'h:mm a')]);
    await visit(s, '/activity?days=0'); await page.waitForSelector('td');
    const both = await until(async () => { const t = await stamps(); return /(?<!\d)\d{2}\.\d{2}\.\d{4} \d{1,2}:\d{2} [ap]m\b/.test(t) && t; }, 'a play’s time written as 31.01.2026 1:01 pm');
    assert(both, 'no timestamp in the chosen formats');
    await visit(s, '/settings/appearance');
    await Promise.all([reload(), page.select('#f-date_format', '')]);
    await Promise.all([reload(), page.select('#f-time_format', '')]);
    await visit(s, '/activity?days=0'); await page.waitForSelector('td');
    assert(!/\d{2}\.\d{2}\.\d{4}|\d [ap]m\b/.test(await stamps()), 'the language’s own way did not come back');
  });
  await journey('library make-up: an answer that fails takes the whole section, heading and picker, with it', async () => {
    const t = await open(process.env.ADMIN_TOKEN, 1440, 900); const p = t.page;
    try {
      await p.setRequestInterception(true);
      p.on('request', (r) => (r.url().includes('/api/library/insights') ? r.respond({ status: 500, contentType: 'application/json', body: '{"error":"no"}' }) : r.continue()));
      await t.page.goto(BASE + '/libraries', { waitUntil: 'networkidle2' }); await p.waitForSelector('.lib-card');
      await until(async () => (await p.$eval('.makeup-head', (e) => e.closest('section').hidden).catch(() => true)), 'the make-up to hide');
    } finally { await t.close(); }
  });
  await journey('prefetch: after the warm-up the main pages open at once, without a skeleton; a title opens at once after resting the pointer on it', async () => {
    await visit(s, '/');
    const open = (selector, ready) => page.evaluate(async (selector, ready) => { const t0 = performance.now(); document.querySelector(selector).click();
      while (!document.querySelector(ready)) { if (performance.now() - t0 > 3000) return 9999; await new Promise((r) => requestAnimationFrame(r)); } return performance.now() - t0; }, selector, ready);
    // The warm-up starts about a second after the first page and fetches one thing at a time while
    // the browser is idle, so how long it takes is a property of the machine. Wait for the first
    // page to be warm rather than for a number that has to cover the slowest machine anyone runs on.
    const PAGES = [['.fui-desktop-nav__link[href=\"/libraries\"]', '.lib-card .lib-name'], ['.lib-card', '.fui-stat-tile__grid--three .fui-stat-tile__value'], ['.fui-desktop-nav__link[href=\"/users\"]', '.user-cell'], ['.fui-desktop-nav__link[href=\"/playback\"]', '.fui-card']];
    await until(async () => {
      const ms = await open(PAGES[0][0], PAGES[0][1]);
      if (ms < 120) return true;
      await visit(s, '/');                      // not warm yet: back to the dashboard and let it get on
      return false;
    }, 'the prefetcher to warm the first page', 15000);
    for (const [sel, ready] of PAGES.slice(1)) {
      const ms = await until(async () => { const t = await open(sel, ready); return t < 120 ? t : false; }, `${sel} to open from the cache`, 6000);
      assert(ms < 120, `${sel} took ${Math.round(ms)} ms`);
    }
    await visit(s, '/'); const link = await page.$('a[href^="/items/"]'); const href = await link.evaluate((a) => a.getAttribute('href')); await link.hover();
    // Intent takes 90 ms of the pointer resting, then a fetch: wait for the title to be warm.
    const ms = await until(async () => {
      const t = await open(`a[href="${href}"]`, '.item-hero .fui-page-header__title');
      if (t < 120) return t;
      await visit(s, '/'); await (await page.$(`a[href="${href}"]`)).hover();
      return false;
    }, 'the hovered title to be prefetched', 8000);
    assert(ms < 120, `hovered title took ${Math.round(ms)} ms`);
  });
  await journey('timeline: the library choice survives a reload', async () => {
    await visit(s, `/users/${ADMIN}/timeline`); await page.evaluate(() => [...document.querySelectorAll('.fui-chip--toggle')].find((x) => x.textContent.includes('Shows')).click());
    await until(async () => (await page.$$eval('.stop.is-episode', (e) => e.length)) === 0, 'the episodes to go');
    await page.reload({ waitUntil: 'networkidle2' });
    await until(() => page.$('.fui-chip--toggle'), 'the chips to come back');
    eq(await page.$$eval('.fui-chip--toggle', (e) => e.find((x) => x.textContent.includes('Shows')).getAttribute('aria-pressed')), 'false', 'Shows came back on'); eq(await page.$$eval('.stop.is-episode', (e) => e.length), 0);
  });
  await journey('dashboard: recently added is a shelf of 30 that scrolls inside itself with its arrows, and a card opens the title', async () => {
    await visit(s, '/'); eq(await page.$$eval('.shelf-section:first-of-type .shelf-card, .shelf[aria-label^="Recently"] .shelf-card', (e) => new Set(e).size), 30); eq(await page.$eval('.shelf-arrows button:first-child', (e) => e.getAttribute('aria-disabled')), 'true', 'back arrow at the start');
    await page.click('.shelf-arrows button:last-child');
    assert((await settled(() => page.$eval('.shelf', (e) => e.scrollLeft))) > 100, 'the arrow did not scroll');
    assert(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)), 'the page scrolls sideways');
    await page.click('.shelf-arrows button:first-child');
    await settled(() => page.$eval('.shelf', (e) => e.scrollLeft));
    await page.click('.shelf-card');
    await until(() => /\/items\//.test(page.url()), 'the card to open its title');
  });
  await journey('dashboard: “Coming up” is a second shelf, a title in the library opens its page, one that is not yet is not a link', async () => {
    await visit(s, '/'); await page.waitForSelector('.shelf[aria-label^="Coming up"] .shelf-card', { timeout: 8000 });
    const cards = await page.$$eval('.shelf[aria-label^="Coming up"] .shelf-card', (els) => els.map((e) => [e.tagName, e.querySelector('.shelf-name').textContent, e.querySelector('.shelf-when').textContent]));
    assert(cards.length >= 5, `only ${cards.length} cards`); assert(cards.some(([tag, name]) => tag === 'SPAN' && name === 'Paper Lanterns'), 'a title that is not in the library is a link');
    assert(cards.some(([tag, name]) => tag === 'A' && name === 'Low Orbit'), 'a title in the library is not a link'); // The day is named from the viewer's clock and the server's, which need not agree (this instance runs on
// London time); what must hold is that there is a day and a time, and that the time is not to the second.
    assert(/\d/.test(cards[0][2]) && !/:\d\d:\d\d/.test(cards[0][2]), `air time: ${cards[0][2]}`);
  });
  // The context menu (FinUI context-menu, 2.2.0): finstats' own, wherever a title, a person or a library is a link.
  const menuShown = () => page.evaluate(() => { const m = document.querySelector('.fui-context-menu'); return !!m && !m.hidden && m.getClientRects().length > 0; });
  const menuWords = () => page.$$eval('.fui-context-menu [role="menuitem"]', (els) => els.map((e) => e.textContent.trim()));
  await journey('dashboard: right-clicking a title opens finstats’ own menu where the pointer is, with what can be done to it; Esc closes it, gives the focus back and stays on the page', async () => {
    await visit(s, '/'); await page.$eval('.shelf .shelf-card', (e) => e.scrollIntoView({ block: 'center' })); await wait(300);
    const card = await page.$('.shelf a.shelf-card'); const href = await card.evaluate((a) => a.getAttribute('href'));
    const box = await card.boundingBox(); const x = Math.round(box.x + 30), y = Math.round(box.y + 40);
    await page.mouse.click(x, y, { button: 'right' });
    await until(menuShown, 'the menu to open');
    const words = await menuWords();
    for (const w of ['Open', 'Open in a new tab', 'Open in Jellyfin', 'Copy link']) assert(words.includes(w), `the menu lacks “${w}”: ${words.join(' · ')}`);
    assert(words.some((w) => /watchlist/i.test(w)), `a film or a show offers the watchlist: ${words.join(' · ')}`);
    const r = await page.$eval('.fui-context-menu', (m) => { const b = m.getBoundingClientRect(); return [b.left, b.top]; });
    assert(Math.abs(r[0] - x) <= 2 && Math.abs(r[1] - y) <= 2, `it opened at ${r} rather than where it was pressed, ${x},${y}`);
    eq(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Open', 'the first item has the focus');
    await page.keyboard.press('Escape');
    await until(async () => !(await menuShown()), 'Esc to close the menu');
    eq(await page.evaluate(() => document.activeElement?.getAttribute('href')), href, 'the focus went back to the title');
    eq(new URL(page.url()).pathname, '/', 'Esc closed the menu and did not step back a page');
  });
  await journey('the keyboard opens the same menu: Shift+F10 on a title, a letter finds an item, Enter does it, and the title goes on the watchlist', async () => {
    await visit(s, '/');
    const listed = new Set((await call('/api/me/watchlist/keys')).json.entries.flatMap((e) => e.item_ids));
    const hrefs = await page.$$eval('.shelf a.shelf-card', (as) => as.map((a) => a.getAttribute('href')));
    const href = hrefs.find((h) => { const id = h.split('/').pop(); return !listed.has(id) && sql(`select type from items where id='${id}'`) === 'Movie'; });
    assert(href, 'no film on the shelf that is not on the watchlist already'); const id = href.split('/').pop();
    await page.$eval(`.shelf a.shelf-card[href="${href}"]`, (a) => { a.scrollIntoView({ block: 'center' }); a.focus(); });
    await page.keyboard.down('Shift'); await page.keyboard.press('F10'); await page.keyboard.up('Shift');
    await until(menuShown, 'Shift+F10 to open the menu');
    await page.keyboard.press('ArrowDown');
    eq(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Open in a new tab', 'the arrow moved down one');
    await page.keyboard.type('a');
    eq(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Add to watchlist', 'a letter found the item it starts');
    await page.keyboard.press('Enter');
    await until(async () => !(await menuShown()), 'Enter to close the menu');
    const entry = await until(async () => (await call('/api/me/watchlist/keys')).json.entries.find((e) => e.item_ids.includes(id)), 'the title to be on the watchlist');
    eq(new URL(page.url()).pathname, '/', 'choosing the watchlist did not also open the title');
    await call(`/api/me/watchlist/${entry.id}`, { method: 'DELETE' });
  });
  await journey('a scroll carries the context menu with its title, and only the title leaving the screen closes it', async () => {
    // The owner's rule (2.2.0): closing at any scroll shut a menu opened from the keyboard in the frame it opened.
    await visit(s, '/activity?days=0&per_page=100');
    const link = await page.evaluateHandle(() => [...document.querySelectorAll('main table a[href^="/items/"]')].find((a) => { const r = a.getBoundingClientRect(); return r.top > 200 && r.bottom < innerHeight - 200; }));
    assert(await link.evaluate((a) => !!a), 'no title in the middle of the screen to open a menu on');
    const box = await link.boundingBox();
    await page.mouse.click(box.x + 5, box.y + box.height / 2, { button: 'right' });
    await until(menuShown, 'the menu to open');
    const at = async () => page.$eval('.fui-context-menu', (m) => m.getBoundingClientRect().top);
    const before = await at();
    await page.evaluate(() => window.scrollBy(0, 80));
    await until(async () => Math.abs((await at()) - (before - 80)) <= 3, 'the menu to move up with its title', 3000);
    assert(await menuShown(), 'a short scroll closed the menu');
    // Scrolled until the title is off the top of the screen: the menu goes with it.
    await page.evaluate((y) => window.scrollBy(0, y), Math.ceil(box.y + 400));
    await until(async () => !(await menuShown()), 'the menu to close once its title left the screen', 3000);
  });
  await journey('on a phone, holding a finger on a title opens the menu, and letting go does not also open the title', async () => {
    const phone = await open(process.env.ADMIN_TOKEN, 390, 800);
    try {
      const pg = phone.page;
      await pg.setViewport({ width: 390, height: 800, hasTouch: true, isMobile: true });
      await visit(phone, '/');
      const card = await until(() => pg.$('.shelf a.shelf-card'), 'a title on the shelf'); await card.evaluate((a) => a.scrollIntoView({ block: 'center' })); await wait(300);
      const box = await card.boundingBox(); const x = box.x + 20, y = box.y + 30;
      await pg.touchscreen.touchStart(x, y); await wait(750); await pg.touchscreen.touchEnd();
      await until(() => pg.evaluate(() => { const m = document.querySelector('.fui-context-menu'); return !!m && !m.hidden && m.getClientRects().length > 0; }), 'a long-press to open the menu');
      await wait(400);
      eq(new URL(pg.url()).pathname, '/', 'the long-press also opened the title');
      const r = await pg.$eval('.fui-context-menu', (m) => { const b = m.getBoundingClientRect(); return [b.left, b.right, b.top, b.bottom]; });
      assert(r[0] >= 0 && r[1] <= 390 && r[2] >= 0 && r[3] <= 800, `the menu leaves the screen: ${r}`);
    } finally { await phone.close(); }
  });
  await journey('Coming up: a film or a show not in the library yet has a menu too: the watchlist by its ids, its page on TMDB or TVDB, Pipeline', async () => {
    await visit(s, '/');
    const cardOf = (name) => until(() => page.evaluateHandle((n) => [...document.querySelectorAll('.shelf[aria-label^="Coming up"] .shelf-card')].find((c) => c.querySelector('.shelf-name')?.textContent === n) || null, name).then((h) => h.asElement()), `${name} in Coming up`);
    const film = await cardOf('The Cartographer');
    eq(await film.evaluate((c) => c.tagName), 'SPAN', 'the film is not in the library, so its card is no link');
    await film.evaluate((c) => c.scrollIntoView({ block: 'center', inline: 'center' })); await wait(400);
    let box = await film.boundingBox();
    await page.mouse.click(box.x + 30, box.y + 40, { button: 'right' });
    await until(menuShown, 'the menu to open on a film that is not in the library');
    let words = await menuWords();
    for (const w of ['In Pipeline', 'Add to watchlist', 'Open on TMDB', 'Copy title']) assert(words.includes(w), `the menu lacks “${w}”: ${words.join(' · ')}`);
    assert(!words.some((w) => /^Open$|new tab|Jellyfin|Copy link/.test(w)), `a title that is not here has no page of its own here or in Jellyfin: ${words.join(' · ')}`);
    eq(await page.$$eval('.fui-context-menu [role="menuitem"]', (els) => els.find((e) => e.textContent.trim() === 'Open on TMDB').getAttribute('href')), 'https://www.themoviedb.org/movie/981002');
    await page.$$eval('.fui-context-menu [role="menuitem"]', (els) => els.find((e) => e.textContent.trim() === 'Add to watchlist').click());
    const entry = await until(async () => (await call('/api/me/watchlist/keys')).json.entries.find((e) => e.tmdb_id === '981002'), 'the film to be on the watchlist by its TMDB id');
    await call(`/api/me/watchlist/${entry.id}`, { method: 'DELETE' });
    const show = await cardOf('Paper Lanterns');
    await show.evaluate((c) => c.scrollIntoView({ block: 'center', inline: 'center' })); await wait(400);
    box = await show.boundingBox();
    await page.mouse.click(box.x + 30, box.y + 40, { button: 'right' });
    await until(async () => (await menuWords()).includes('Open on TVDB'), 'the show’s menu to offer TVDB');
    eq(await page.$$eval('.fui-context-menu [role="menuitem"]', (els) => els.find((e) => e.textContent.trim() === 'Open on TVDB').getAttribute('href')), 'https://www.thetvdb.com/dereferrer/series/371005');
    await page.keyboard.press('Escape'); await until(async () => !(await menuShown()), 'Esc to close it');
  });
  await journey('Shift with a right-click is still the browser’s own menu: finstats’ stays shut', async () => {
    await visit(s, '/'); const box = await (await page.$('.shelf a.shelf-card')).boundingBox();
    await page.keyboard.down('Shift'); await page.mouse.click(box.x + 30, box.y + 40, { button: 'right' }); await page.keyboard.up('Shift');
    await wait(300); assert(!(await menuShown()), 'Shift+right-click opened finstats’ menu');
  });
  await journey('a person’s menu offers their profile and their timeline', async () => {
    await visit(s, '/users'); const a = await page.$('main a[href^="/users/"]'); const box = await a.boundingBox();
    await page.mouse.click(box.x + 10, box.y + box.height / 2, { button: 'right' });
    await until(menuShown, 'the menu to open on a person');
    const words = await menuWords();
    for (const w of ['Open', 'Timeline', 'Open in a new tab', 'Copy link']) assert(words.includes(w), `a person’s menu lacks “${w}”: ${words.join(' · ')}`);
    // Their own list is a page of theirs (this is the administrator, the first person listed); a title's actions are not.
    assert(!words.some((w) => /^(Add to|Remove from) watchlist$|Jellyfin/.test(w)), `a person is offered a title’s actions: ${words.join(' · ')}`);
    await page.mouse.click(5, 5); await until(async () => !(await menuShown()), 'a press elsewhere to close it');
  });
  await journey('dashboard: the shelf answers shift+wheel (small notches add up, even fast ones) and the keyboard: arrows one poster, End and Home the ends', async () => {
    await visit(s, '/'); await page.$eval('.shelf', (e) => e.scrollIntoView({ block: 'center' })); await wait(400);
    const left = () => page.$eval('.shelf', (e) => Math.round(e.scrollLeft)); const box = await (await page.$('.shelf')).boundingBox(); await page.mouse.move(box.x + 300, box.y + 100);
    const y0 = await page.evaluate(() => window.scrollY);
    await page.keyboard.down('Shift'); for (let i = 0; i < 4; i++) { await page.mouse.wheel({ deltaY: 48 }); await wait(30); } await page.keyboard.up('Shift'); await wait(1200);
    assert(Math.abs((await left()) - 4 * 148) <= 3, `4 notches moved ${await left()} px, not 4 posters: 0 = springs back (scroll-snap), more = overshoots a flick`);
    await page.$eval('.shelf', (e) => { e.scrollLeft = 0; }); await wait(300); await page.keyboard.down('Shift'); for (let i = 0; i < 4; i++) { await page.mouse.wheel({ deltaY: 100 }); await wait(30); } await page.keyboard.up('Shift'); await wait(1200);
    assert(Math.abs((await left()) - 4 * 148) <= 3, `4 notches of 100 px (Chromium's size) moved ${await left()} px`); eq(await page.evaluate(() => window.scrollY), y0, 'the page scrolled instead');
    await page.keyboard.down('Shift'); for (let i = 0; i < 8; i++) { await page.mouse.wheel({ deltaY: -48 }); await wait(30); } await page.keyboard.up('Shift'); await wait(1200); eq(await left(), 0, 'back at the start');
    await page.focus('.shelf'); for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    const three = await settled(left); assert(Math.abs(three - 3 * 148) <= 3, `3 × ArrowRight → ${three}`);
    await page.keyboard.press('ArrowLeft'); assert(Math.abs((await settled(left)) - 2 * 148) <= 3, 'ArrowLeft');
    await page.keyboard.press('End'); const atEnd = await settled(left); const max = await page.$eval('.shelf', (e) => e.scrollWidth - e.clientWidth); assert(Math.abs(atEnd - max) <= 2, `End → ${atEnd} of ${max}`);
    eq(await page.$eval('.shelf-arrows button:last-child', (e) => e.getAttribute('aria-disabled')), 'true', 'forward arrow at the end');
    await page.keyboard.press('Home'); eq(await settled(left), 0, 'Home');
    await page.mouse.wheel({ deltaY: 300 }); await wait(500); assert((await page.evaluate(() => window.scrollY)) > y0, 'a plain wheel over the shelf no longer scrolls the page'); eq(await left(), 0, 'a plain wheel moved the shelf');
  });
  await journey('footer: a link to the repository that opens in a new tab and tells it nothing', async () => {
    await visit(s, '/'); const a = await page.$eval('.statusbar a[href^="https://github.com/"]', (e) => ({ href: e.href, target: e.target, rel: e.rel, text: e.textContent.trim(), svg: !!e.querySelector('svg') }));
    eq(a, { href: 'https://github.com/finstats/finstats', target: '_blank', rel: 'noopener noreferrer', text: 'Repo', svg: true });
  });
  await journey('footer: Repo and the version are buttons whose hover covers themselves and nothing beside them', async () => {
    // 2.0.5: the "·" between the items was the version link's own ::before, and its left padding was taken away for
    // it: hovering the version lit up the dot and the gap before it, a highlight lopsided and far too wide.
    await visit(s, '/');
    const links = await page.$$eval('.statusbar .sb-link', (as) => as.map((a) => {
      const cs = getComputedStyle(a), before = getComputedStyle(a, '::before');
      const r = a.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(a); const t = range.getBoundingClientRect();
      return { text: a.textContent.trim(), padL: cs.paddingLeft, padR: cs.paddingRight, before: before.content, beforePos: before.position,
               gapL: Math.round(t.left - r.left), gapR: Math.round(r.right - t.right) };
    }));
    const ver = links.find((l) => /^v\d/.test(l.text)), repo = links.find((l) => l.text === 'Repo');
    assert(ver && repo, JSON.stringify(links));
    for (const l of [repo, ver]) {
      assert(l.before === 'none' || l.before === 'normal' || l.beforePos === 'absolute', `${l.text}: a separator inside its own box (${l.before})`);
      eq(l.padL, l.padR, `${l.text}: padding ${l.padL} on the left, ${l.padR} on the right`);
      assert(Math.abs(l.gapL - l.gapR) <= 1, `${l.text}: ${l.gapL} px before its text, ${l.gapR} px after`);
    }
    eq(await page.$eval('.statusbar a[href="/changelog"]', (a) => a.title), 'Patch notes');
    // 2.0.6: the pills that replaced them still looked wrong to the owner. Measured: a dot jammed a pixel from a hovered
    // pill, pills almost as tall as the bar, and two hover shapes in one bar (the stream link a full-height strip). One
    // hover box for every link in the bar: the same height and corners, centred with room above and below, and the dots
    // with clear space on both sides of every box.
    const bar = await page.$eval('.statusbar', (b) => {
      const B = b.getBoundingClientRect(), top = B.top + b.clientTop;
      const boxes = [...b.querySelectorAll('.sb-link')].filter((a) => a.offsetWidth).map((a) => {
        const r = a.getBoundingClientRect(), cs = getComputedStyle(a);
        return { text: a.textContent.trim(), h: Math.round(r.height), radius: cs.borderTopLeftRadius, above: Math.round((r.top - top) * 2) / 2, below: Math.round((B.bottom - r.bottom) * 2) / 2, left: r.left, right: r.right };
      });
      // 2.0.7: the dot between two items is an element of its own, laid out between them, not a ::before placed by
      // hand (which the owner saw was never quite centred). Its glyph, where it really is, and the boxes either side.
      const dots = [...b.querySelectorAll('.sb-sep')].filter((e) => e.offsetWidth).map((e) => {
        const range = document.createRange(); range.selectNodeContents(e); const g = range.getBoundingClientRect();
        const prev = e.previousElementSibling.getBoundingClientRect(), next = e.nextElementSibling.getBoundingClientRect();
        return { l: g.left, r: g.right, before: Math.round((g.left + g.width / 2 - prev.right) * 10) / 10, after: Math.round((next.left - (g.left + g.width / 2)) * 10) / 10,
                 nextShown: !!e.nextElementSibling.offsetWidth, prevShown: !!e.previousElementSibling.offsetWidth };
      });
      const beforeContent = [...b.querySelectorAll('.sb-item')].map((e) => getComputedStyle(e, '::before').content).filter((c) => c.includes('·'));
      return { boxes, dots, beforeContent, inner: B.height - b.clientTop };
    });
    eq(bar.beforeContent.length, 0, 'a separator is still a ::before');
    assert(bar.dots.length >= 3, `${bar.dots.length} separators between the items`);
    for (const d of bar.dots) {
      assert(d.prevShown && d.nextShown, 'a separator shown beside an item that is not');
      assert(Math.abs(d.before - d.after) <= 1, `a separator ${d.before} px from the item before it and ${d.after} px from the one after`);
    }
    const hs = new Set(bar.boxes.map((x) => x.h)), rs = new Set(bar.boxes.map((x) => x.radius));
    eq(hs.size, 1, `hover boxes of different heights: ${JSON.stringify(bar.boxes.map((x) => [x.text, x.h]))}`);
    eq(rs.size, 1, `hover boxes with different corners: ${JSON.stringify(bar.boxes.map((x) => [x.text, x.radius]))}`);
    for (const x of bar.boxes) {
      assert(x.h <= bar.inner - 6, `${x.text}: its hover box is ${x.h} px in a bar of ${bar.inner}`);
      assert(Math.abs(x.above - x.below) <= 1, `${x.text}: ${x.above} px above its box, ${x.below} px below`);
      for (const d of bar.dots) {
        const clear = Math.max(d.l - x.right, x.left - d.r);
        assert(clear >= 4 || (d.r < x.left - 4) || (d.l > x.right + 4), `${x.text}: a separator ${Math.round(clear * 10) / 10} px from its hover box`);
      }
    }
  });
  await journey('recap: the share button and the rank under the headline keep a gap between them, wide or narrow', async () => {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await page.setViewport({ width: w, height: h });
      await visit(s, '/recap?year=2025');
      await until(() => page.$('.rc-share'), 'the share button');
      const gap = await until(() => page.evaluate(() => {
        const a = document.querySelector('.rc-share'), b = document.querySelector('.rc-hero-rank');
        if (!a || !b) return null;
        const r1 = a.getBoundingClientRect(), r2 = b.getBoundingClientRect();
        // The space between the two boxes, across or down, whichever way they sit.
        return { px: Math.max(r2.left - r1.right, r1.left - r2.right, r2.top - r1.bottom, r1.top - r2.bottom) };
      }), 'the rank beside the share button').then((g) => g.px);
      assert(gap >= 8, `at ${w} px the share button and the rank are ${Math.round(gap)} px apart`);
    }
    await page.setViewport({ width: 1440, height: 900 });
  });
  await journey('recap: Play your year opens the story full screen, deals the pack, plays a theme song, walks to the end with the keys and closes back to the page', async () => {
    await page.setViewport({ width: 1440, height: 900 });
    await visit(s, '/recap?year=2025');
    // The browser keeps 250 of these by default, which the story's pictures fill before its last songs are asked for.
    await page.evaluate(() => performance.setResourceTimingBufferSize(5000));
    const before = s.problems.length;
    await (await until(() => page.$('.rc-play'), 'the Play button beside Share')).click();
    await until(() => page.$('.st[role="dialog"]'), 'the story, full screen');
    const slide = () => page.evaluate(() => document.querySelector('.st').dataset.slide);
    const seen = [];
    for (let i = 0; i < 80; i++) {
      const at = await slide();
      if (seen[seen.length - 1] !== at) seen.push(at);
      if (at === 'outro') break;
      if (at === 'pack') {
        // Tear it open with a tap; once the cards have fanned, going on deals the front card into the first actor slide.
        await page.click('.st-pack3d');
        await until(() => page.$('.st-fan.is-fanned'), 'the pack opened and fanned its cards', 8000);
        await wait(1200);
        await page.keyboard.press('ArrowRight');
        await until(async () => /^actor/.test(await slide()), 'the front card dealt into the first actor slide', 4000);
        // The slide is named two frames before it is shown.
        await until(() => page.$('.st-slide.is-in .st-card-holder .st-card'), 'the dealt card stands in its slot', 2000);
        await until(() => page.$('.st-slide.is-in img.st-card-photo'), 'the dealt card shows the actor\'s portrait', 2000);
        continue;
      }
      await page.keyboard.press('ArrowRight');
      await wait(250);
    }
    for (const k of ['intro', 'hours', 'show3', 'show1', 'showlist', 'outro']) assert(seen.includes(k), `the story never showed ${k}: ${seen.join(' ')}`);
    assert(seen.indexOf('show3') < seen.indexOf('show2') && seen.indexOf('show2') < seen.indexOf('show1'), `a countdown counts down: ${seen.join(' ')}`);
    const themes = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/theme/item/')).length);
    assert(themes > 0, 'no theme song was asked for');
    await page.keyboard.press('Escape');
    await until(async () => !(await page.$('.st')), 'Esc closed the story');
    eq(new URL(page.url()).pathname, '/recap', 'the page is still the recap');
    eq(await page.evaluate(() => document.body.style.overflow), '', 'the page scrolls again');
    eq(s.problems.slice(before), [], 'the story raised no error');
  });
  await journey('a title names the language it was made in, and the Playback page how much was watched in it', async () => {
    const write = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 5000', process.env.QA_DB, q], { encoding: 'utf8' }).trim();
    await visit(s, '/playback?days=0');
    const cards = () => page.$$eval('main .fui-card', (cs) => cs.map((c) => c.innerText));
    assert(!(await cards()).some((c) => /In the original language|In another language/.test(c)), 'a card with nothing to compare');
    const film = write("select i.id from playbacks p join items i on i.id = p.item_id where i.type = 'Movie' and i.removed = 0 and p.audio_language = 'eng' and p.video_codec is not null and p.deleted_at is null limit 1");
    write(`update items set original_language = 'jpn' where id = '${film}'`);
    try {
      await visit(s, '/playback?days=0');
      await until(async () => (await cards()).some((c) => c.includes('Original language') && c.includes('In another language')), 'the original language card');
      await visit(s, `/items/${film}?days=0`);
      await until(async () => /Original\s+Japanese/.test(await page.$eval('.item-langs-box', (e) => e.innerText).catch(() => '')), 'the title says Japanese');
    } finally { write(`update items set original_language = null where id = '${film}'`); }
  });
  // 2.4.0: the year's #1 always hung in the middle of the poster wall, so the last countdown gave itself away.
  // Nor may it be lit where it cannot be seen: a phone shows three columns of the seven, one on its side two rows.
  await journey('recap: the poster of every countdown, the year\'s #1 included, hangs anywhere on the part of the wall this screen shows', async () => {
    const { hangWall } = await load('recap/wall');
    {
      for (const [w, h2, cols, rows] of [[1440, 900, [1, 5], [1, 3]], [390, 800, [2, 4], [1, 3]], [844, 390, [1, 5], [1, 2]]]) {
        // The wall the scene hangs (recap/wall.ts), many times over; the next journey holds the story to it.
        const show = { image_item_id: '1:' + 'a'.repeat(32) }, play = { shows: [show], wall: ['1:' + 'b'.repeat(32), '1:' + 'c'.repeat(32)] };
        const of = (rank) => Array.from({ length: 200 }, () => { const wall = hangWall(play, rank, show.image_item_id, { width: w, height: h2 }); eq(wall.posters.indexOf(show.image_item_id), wall.pick, 'where its poster hangs'); return wall.pick; });
        const places = { 1: of(1), 2: of(2), 3: of(3) };
        const wanted = [];
        for (let r = rows[0]; r <= rows[1]; r++) for (let c = cols[0]; c <= cols[1]; c++) wanted.push(r * 7 + c);
        for (const [rank, at] of Object.entries(places)) {
          const hung = [...new Set(at)].sort((a, b) => a - b);
          assert(hung.every((i) => wanted.includes(i)), `${w}x${h2} #${rank} hung out of sight: ${hung.join(' ')}`);
          assert(hung.length >= wanted.length - 2, `${w}x${h2} #${rank} only ever hung in ${hung.join(', ')} of ${wanted.join(', ')}`);
        }
      }
    }
  });
  // 2.4.1: on a phone the poster the light stops at could be cut off by the edge of the screen.
  await journey('recap: every poster of the wall that can be lit is whole on the screen, on every phone, upright or on its side', async () => {
    const { hangWall } = await load('recap/wall');
    for (const [w, h] of [[320, 568], [360, 740], [390, 800], [430, 932], [600, 900], [768, 1024], [740, 360], [932, 430], [1440, 900]]) {
      await page.setViewport({ width: w, height: h });
      await visit(s, '/recap?year=2025');
      await (await until(() => page.$('.rc-play'), 'the Play button')).click();
      await until(() => page.$('.st[role="dialog"]'), 'the story');
      for (let i = 0; i < 40 && await page.evaluate(() => document.querySelector('.st').dataset.slide) !== 'show3'; i++) { await page.keyboard.press('ArrowRight'); await wait(200); }
      // Where the show's poster may hang on this screen, as the scene itself picks it.
      const places = [...new Set(Array.from({ length: 150 }, () => hangWall({ shows: [{ image_item_id: null }], wall: [] }, 3, null, { width: w, height: h }).pick))];
      const cut = await until(() => page.evaluate(async (places) => {
        const plane = [...document.querySelectorAll('.st-wall-plane')].pop();
        const drift = plane && plane.getAnimations().find((a) => a.animationName === 'st-drift');
        if (!drift) return null;
        plane.getAnimations().forEach((a) => a.pause());
        const bad = [];
        for (const t of [2400, 2400 + 6999]) {
          drift.currentTime = t;
          for (const i of places) {
            const e = plane.children[i], was = e.className; e.style.transition = 'none'; e.classList.add('is-lit');
            const r = e.getBoundingClientRect(); e.className = was;
            if (r.left < 4 || r.right > innerWidth - 4 || r.top < 0 || r.bottom > innerHeight) bad.push(`place ${i}: ${Math.round(r.left)}..${Math.round(r.right)} by ${Math.round(r.top)}..${Math.round(r.bottom)}`);
          }
        }
        return { bad, n: places.length, pick: [...plane.children].findIndex((e) => e.classList.contains('is-pick')) };
      }, places), 'the wall, drifting', 9000);
      assert(places.includes(cut.pick), `${w}x${h}: the story hung its poster in place ${cut.pick}, not one of ${places.join(' ')}`);
      assert(cut.n >= 5, `only ${cut.n} places`);
      assert(!cut.bad.length, `${w}x${h}: cut off by the screen: ${cut.bad.slice(0, 4).join('; ')}`);
      await page.keyboard.press('Escape');
    }
    await page.setViewport({ width: 1440, height: 900 });
  });
  // 2.4.1: on a short phone, and on every phone held sideways, slides went under the top bar or off the screen.
  await journey('recap: on a short phone and on one held sideways every slide of the story is whole, below the top bar', async () => {
    const bad = [];
    for (const [w, h] of [[320, 568], [390, 664], [740, 360], [932, 430]]) {
      await page.setViewport({ width: w, height: h });
      // Without motion every slide is at once where it ends up.
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      await visit(s, '/recap?year=2025');
      await (await until(() => page.$('.rc-play'), 'the Play button')).click();
      await until(() => page.$('.st[role="dialog"]'), 'the story');
      const seen = new Set();
      for (let i = 0; i < 70; i++) {
        const at = await page.evaluate(() => document.querySelector('.st').dataset.slide);
        if (!seen.has(at)) {
          seen.add(at);
          if (at === 'outro') break;   // it scrolls
          await wait(/^show\d|persona|hours|first/.test(at) ? 900 : 350);
          bad.push(...await page.evaluate((where) => {
            const top = document.querySelector('.st-top').getBoundingClientRect().bottom - 2, out = [];
            for (const e of document.querySelectorAll('.st-slide.is-in *')) {
              if (e.closest('.st-wall, .st-sheet, .st-crate, .st-row-open, .st-orbit, .st-fan, .st-pack3d, [aria-hidden="true"], svg, .st-card-back, .st-card-cover')) continue;
              const text = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
              if (!(text || e.tagName === 'IMG') || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
              const r = e.getBoundingClientRect(), card = e.closest('.st-card-face')?.getBoundingClientRect();
              if (r.width < 2) continue;
              const box = { l: 0, t: top, r: innerWidth, b: innerHeight, ...(card && { b: card.bottom, r: card.right }) };
              if (r.left < box.l - 1 || r.top < box.t - 1 || r.right > box.r + 1 || r.bottom > box.b + 1) out.push(`${where}: ${e.className || e.tagName} “${e.textContent.trim().slice(0, 20)}” ${Math.round(r.left)}..${Math.round(r.right)} by ${Math.round(r.top)}..${Math.round(r.bottom)}, not in ${Math.round(box.t)}..${Math.round(box.b)}`);
            }
            return out;
          }, `${w}x${h} ${at}`));
        }
        await page.keyboard.press('ArrowRight');
        await wait(120);
      }
      assert(seen.has('outro') && seen.size > 12, `${w}x${h}: only saw ${[...seen].join(' ')}`);
      await page.keyboard.press('Escape');
    }
    await page.emulateMediaFeatures([]);
    await page.setViewport({ width: 1440, height: 900 });
    assert(!bad.length, `${bad.length}:\n${bad.slice(0, 25).join('\n')}`);
  });
  // 2.4.0: the story's sound could only be on or off.
  await journey('recap: the story has a volume, by drag and by key, which mutes at nothing, comes back where it was and is kept', async () => {
    const V = '.st .st-vol [role="slider"]';
    const now = () => page.$eval(V, (e) => Number(e.getAttribute('aria-valuenow')));
    const kept = () => page.evaluate(() => [localStorage.getItem('finstats.recap.volume'), localStorage.getItem('finstats.recap.muted')]);
    const label = () => page.$eval('.st .st-vol button', (e) => e.getAttribute('aria-label'));
    const at = () => page.evaluate(() => document.querySelector('.st').dataset.slide);
    const open = async () => { await visit(s, '/recap?year=2025'); await (await until(() => page.$('.rc-play'), 'the Play button')).click(); await until(() => page.$(V), 'the volume', 5000); await page.mouse.move(400, 400); await wait(700); };
    // Out only while a pointer is on it, and the button where it was all along.
    const look = () => page.evaluate(() => { const b = document.querySelector('.st-vol button').getBoundingClientRect(), v = document.querySelector('.st-vol .fui-slider'), r = v.getBoundingClientRect(); return { x: Math.round(b.x), wide: Math.round(r.width), seen: Number(getComputedStyle(v).opacity), left: r.right <= b.left + 1 }; });
    const out = async () => { await page.hover('.st-vol button'); await until(async () => { const l = await look(); return l.wide >= 60 && l.seen === 1; }, 'the slider out'); await wait(250); };
    const before = s.problems.length;
    try {
      await page.setViewport({ width: 1440, height: 900 });
      await visit(s, '/recap?year=2025');
      await page.evaluate(() => { localStorage.removeItem('finstats.recap.volume'); localStorage.removeItem('finstats.recap.muted'); });
      await open();
      eq([await now(), await page.$eval(V, (e) => e.getAttribute('aria-label'))], [100, 'Volume']);
      const alone = await look(); eq([alone.wide, alone.seen], [0, 0], 'the slider is out with no pointer on it');
      await out(); const there = await look(); eq([there.x, there.left], [alone.x, true], 'the button moved, or the slider is not to the left of it');
      await page.mouse.move(400, 400); await until(async () => (await look()).wide === 0, 'the slider in again'); eq((await look()).x, alone.x);
      // The keys move it without turning the slide.
      await page.focus(V); await page.keyboard.press('ArrowLeft');
      eq([await now(), await at()], [95, 'intro'], 'an arrow on the volume');
      // A drag moves it, and afterwards the arrows belong to the story again.
      await page.evaluate(() => document.activeElement.blur()); await out();
      const r = await page.$eval('.st .fui-slider__track', (e) => { const b = e.getBoundingClientRect(); return { x: b.left, y: b.top + b.height / 2, w: b.width }; });
      await page.mouse.move(r.x + r.w * 0.9, r.y); await page.mouse.down(); await page.mouse.move(r.x + r.w * 0.5, r.y, { steps: 5 }); await page.mouse.up();
      eq([await now(), await at()], [50, 'intro'], 'a drag to the middle');
      eq(await kept(), ['0.5', '0']);
      await page.keyboard.press('ArrowRight');
      await until(async () => (await at()) !== 'intro', 'the next slide after a drag');
      if (process.env.QA_SHOT) { await wait(1500); await page.screenshot({ path: `${process.env.QA_SHOT}/vol-1440.png` }); }
      eq(await now(), 50, 'the arrow after a drag moved the volume');
      // Muted, it stands at nothing; unmuted, where it was. At nothing, it is muted.
      await page.click('.st .st-vol button'); eq([await now(), await label()], [0, 'Sound on']);
      await page.click('.st .st-vol button'); eq([await now(), await label()], [50, 'Mute']);
      await page.focus(V); await page.keyboard.press('Home'); eq([await now(), await label()], [0, 'Sound on']);
      await page.keyboard.press('ArrowRight'); eq([await now(), await label()], [5, 'Mute'], 'up from nothing');
      await page.keyboard.press('m'); eq(await now(), 0); await page.keyboard.press('m'); eq(await now(), 5);
      // Kept for the next time; narrow, it still fits beside the song's name; and a phone, which cannot hover, has the button alone.
      for (const w of [390, 320]) {
        await page.setViewport({ width: w, height: 800 }); await open(); eq(await now(), 5, 'the volume was not kept'); await out();
        const box = await page.$eval('.st-bar', (e) => { const v = e.querySelector('.st-vol').getBoundingClientRect(); return { left: v.left, right: v.right, over: e.scrollWidth - e.clientWidth }; });
        assert(box.right <= w && box.left >= 0 && box.over <= 0, `at ${w} px: ${JSON.stringify(box)}`);
      }
      await page.setViewport({ width: 390, height: 800, isMobile: true, hasTouch: true }); await open();
      eq(await page.evaluate(() => [matchMedia('(hover: none) and (pointer: coarse)').matches, getComputedStyle(document.querySelector('.st-vol .fui-slider')).display]), [true, 'none'], 'a phone');
      await page.tap('.st-vol button'); eq(await label(), 'Sound on', 'a tap mutes'); await page.tap('.st-vol button'); eq(await label(), 'Mute');
      // What is heard: the one gain everything goes through, falling as an ear hears it.
      const shipped = await withHarness(page);
      const gains = await page.evaluate(async () => {
        const { createSound } = await import('/assets/js/qa.js');
        const make = AudioContext.prototype.createGain, set = AudioParam.prototype.setTargetAtTime; let master = null; const told = [];
        AudioContext.prototype.createGain = function () { const g = make.call(this); if (!master) master = g; return g; };
        AudioParam.prototype.setTargetAtTime = function (v, ...a) { if (master && this === master.gain) told.push(v); return set.call(this, v, ...a); };
        try { const x = createSound(); x.setVolume(1); x.setVolume(0.5); x.setVolume(0); x.toggleMute(); x.destroy(); } finally { AudioContext.prototype.createGain = make; AudioParam.prototype.setTargetAtTime = set; }
        return told;
      });
      await shipped();
      eq(gains, [1, 0.25, 0, 0.25]);
      eq(s.problems.slice(before), [], 'the volume raised no error');
    } finally {
      await page.evaluate(() => { localStorage.removeItem('finstats.recap.volume'); localStorage.removeItem('finstats.recap.muted'); }).catch(() => {});
      await page.setViewport({ width: 1440, height: 900 });
    }
  });
  await journey('recap: a face opens that person; the year switch loads another year', async () => {
    await visit(s, '/recap?year=2025'); await page.evaluate(() => document.querySelector('#rc-people .rc-person').click()); await wait(900); assert(/\/people\//.test(page.url()));
    await visit(s, '/recap?year=2025'); await page.evaluate(() => [...document.querySelectorAll('.rc-years .fui-segmented__option')].find((b) => b.textContent === 'Last 12 months').click()); await wait(1200);
    assert(page.url().includes('year=last12'), page.url()); assert(/12 months/i.test(await page.$eval('.rc-hero-title', (e) => e.textContent)));
  });
  await journey('a table sorts both ways and back, and says so to screen readers', async () => {
    await visit(s, '/users'); const col = () => page.$$eval('main table tbody tr', (r) => r.map((x) => x.cells[0].innerText.trim().split('\n').pop()));
    const original = await col(); const click = () => page.evaluate(() => document.querySelector('main table thead .fui-data-table__sort').click());
    // 2.2.0: the arrow kept its name from before FinUI, which the stylesheet no longer turned, so it pointed up both ways.
    const turned = () => settled(() => page.$eval('main table thead th .fui-data-table__sort svg', (e) => { const m = getComputedStyle(e).transform; return m === 'none' ? 0 : Math.round(Math.atan2(new DOMMatrix(m).b, new DOMMatrix(m).a) * 180 / Math.PI); }).catch(() => 'no arrow'));
    await click(); const az = await col(); eq(az, [...az].sort((a, b) => a.localeCompare(b)), 'A–Z'); eq(await page.$eval('main table thead th', (e) => e.getAttribute('aria-sort')), 'ascending');
    eq(await turned(), 0, 'the arrow points up for A–Z');
    await click(); const za = await col(); eq(za, [...az].reverse(), 'Z–A'); eq(Math.abs(await turned()), 180, 'the arrow points down for Z–A');
    await click(); eq(await col(), original, 'third click restores the order');
  });
  await journey('activity sorts on the server and keeps the order in the address', async () => {
    await visit(s, '/activity?days=0'); await page.evaluate(() => [...document.querySelectorAll('thead .fui-data-table__sort')].find((b) => b.textContent.trim() === 'Progress').click()); await wait(1000);
    assert(/sort=progress&dir=desc/.test(page.url()), page.url()); const first = await page.$eval('main table tbody tr .completion .mono', (e) => e.textContent); eq(first, '100%');
    await page.reload({ waitUntil: 'networkidle2' });
    await until(async () => (await page.$eval('th.is-sorted', (e) => e.textContent.trim()).catch(() => '')) === 'Progress', 'the sort to survive a reload');
  });
  await journey('activity filters are dropdowns you tick: films and episodes without music', async () => {
    await visit(s, '/activity?days=0');
    // Open the media-type dropdown and tick two of the four.
    const open = (label) => page.evaluate((l) => document.querySelector(`.filters [aria-label="${l}"]`).click(), label);
    const tick = (text) => page.evaluate((t) => [...document.querySelectorAll('.fui-combobox__pop:not([hidden]) .fui-combobox__option')].find((o) => o.textContent.trim() === t).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), text);
    const shown = (label) => page.evaluate((l) => document.querySelector(`.filters [aria-label="${l}"] .fui-combobox__label`).textContent.trim(), label);
    eq(await shown('Media type'), 'All types');
    await open('Media type');
    await until(() => page.$('.fui-combobox__pop:not([hidden]) .fui-combobox__option'), 'the type dropdown to open');
    await tick('Movies');
    await until(() => page.url().includes('type=Movie'), 'Movies to reach the address');
    await tick('Episodes');
    await until(() => /type=Movie(%2C|,)Episode/.test(page.url()), 'Episodes to join it in the address');
    await until(async () => (await page.$$eval('main table tbody tr', (r) => r.length)) > 0, 'the list to come back');
    // It stays open while you tick, and the button says what is on without growing with it.
    assert(await page.$eval('.filters [aria-label="Media type"]', (e) => e.getAttribute('aria-expanded')) === 'true', 'the dropdown closed after one tick');
    eq(await shown('Media type'), 'Movies +1');
    assert(/type=Movie%2CEpisode|type=Movie,Episode/.test(page.url()), page.url());
    const both = Number(await page.$eval('.result-count', (e) => e.textContent.replace(/[^0-9]/g, '')));
    // And music really is left out.
    const rows = await page.$$eval('main table tbody tr', (rs) => rs.length);
    assert(rows > 0 && both > 0, 'ticking two types emptied the page');
    const kinds = await page.$$eval('main table tbody tr', (rs) => rs.map((r) => r.className).join(' '));
    assert(!/audio/i.test(kinds), 'music came back for a films-and-episodes filter');
    // Escape closes the dropdown and does not step back a page, which the global handler would.
    await page.keyboard.press('Escape');
    await until(async () => (await page.$eval('.filters [aria-label="Media type"]', (e) => e.getAttribute('aria-expanded'))) === 'false', 'Escape to close the dropdown');
    assert(/\/activity/.test(page.url()), `Escape left the page: ${page.url()}`);
    // "Any type" is nothing ticked, not one more thing to tick: it clears the lot.
    await open('Media type');
    await until(() => page.$('.fui-combobox__pop:not([hidden]) .fui-combobox__option'), 'the dropdown to open again');
    await tick('All types');
    await until(() => !/type=/.test(page.url()), 'the type filter to clear out of the address');
    eq(await shown('Media type'), 'All types');
  });
  await journey('a play imported from Tautulli can be filtered on, and says where it came from', async () => {
    // One of the demo's Jellystat plays, as if Tautulli had brought it.
    const write = (q) => execFileSync('sqlite3', [process.env.QA_DB, q], { encoding: 'utf8' }).trim();
    write(`INSERT INTO playbacks(source, source_id, user_id, user_name, item_id, item_name, item_type, started_at, ended_at, duration_s, play_method)
      SELECT 'tautulli', 'tautulli:qa-1', user_id, user_name, item_id, item_name, item_type, started_at - 86400, ended_at - 86400, duration_s, play_method
      FROM playbacks WHERE source = 'jellystat' ORDER BY id LIMIT 1`);
    try {
      await visit(s, '/activity?days=0');
      const btn = await until(() => page.$('.filters [aria-label="Recorded by"]'), 'the tracker filter');
      await btn.click();
      const offered = await until(async () => { const o = await page.$$eval('.fui-combobox__pop:not([hidden]) .fui-combobox__option', (os) => os.map((x) => x.textContent.trim())); return o.length ? o : false; }, 'the tracker list');
      assert(offered.includes('Tautulli'), `the filter offers ${offered.join(', ')}`);
      await page.keyboard.press('Escape');
      await visit(s, '/activity?days=0&source=tautulli');
      await until(async () => (await page.$$eval('main table tbody tr', (rows) => rows.length)) === 1, 'the one Tautulli play');
      await page.evaluate(() => document.querySelector('main table tbody tr').click());
      const text = await until(async () => { const t = await page.$eval('.play-modal', (e) => e.innerText).catch(() => ''); return t.includes('Watched') ? t : false; }, 'its details');
      assert(/Imported from Tautulli/.test(text), `the play says: ${text.slice(0, 160)}`);
      await page.keyboard.press('Escape');
    } finally { write("DELETE FROM playbacks WHERE source_id = 'tautulli:qa-1'"); }
  });
  await journey('activity offers the trackers the history holds, and none it does not', async () => {
    await visit(s, '/activity?days=0');
    const offered = async () => page.evaluate(async () => {
      const btn = document.querySelector('.filters [aria-label="Recorded by"]');
      if (!btn) return null;
      btn.click();
      for (let i = 0; i < 100 && !document.querySelector('.fui-combobox__pop:not([hidden]) .fui-combobox__option'); i++) await new Promise((r) => setTimeout(r, 20));
      const out = [...document.querySelectorAll('.fui-combobox__pop:not([hidden]) .fui-combobox__option')].map((o) => o.textContent.trim());
      btn.click();
      return out;
    });
    // Exactly the trackers this history holds, and nothing it does not. Read from the database
    // rather than assumed: what the collector has recorded by now is a matter of timing, and the
    // point of the filter is that it follows the data.
    const LABEL = { live: 'FinStats', jellystat: 'Jellystat', streamystats: 'Streamystats', tautulli: 'Tautulli' };
    const held = Object.keys(LABEL).filter((x) => sql(`select exists(select 1 from playbacks where source='${x}')`) === '1');
    assert(held.includes('jellystat'), 'the demo data has no imported history to offer');
    eq(await offered(), held.length > 1 ? ['All trackers', ...held.map((x) => LABEL[x])] : null);
    if (held.length > 1) {
      await page.evaluate(() => document.querySelector('.filters [aria-label="Recorded by"]').click());
      await wait(200);
      await page.evaluate(() => [...document.querySelectorAll('.fui-combobox__pop:not([hidden]) .fui-combobox__option')].find((o) => o.textContent.trim() === 'Jellystat').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
      await until(() => /source=jellystat/.test(page.url()), 'Jellystat to reach the address');
      await until(async () => (await page.$$eval('main table tbody tr', (rows) => rows.length)) > 0, 'the filtered list');
      await page.reload({ waitUntil: 'networkidle2' });
      await until(async () => (await page.$eval('.filters [aria-label="Recorded by"] .fui-combobox__label', (e) => e.textContent.trim())) === 'Jellystat', 'the choice to survive a reload');
    }
    // Somebody whose plays all came from one place has nothing to choose between, so there is no
    // filter at all rather than one that does nothing.
    const one = sql("select user_id from playbacks group by user_id having count(distinct source) = 1 order by count(*) desc limit 1");
    assert(one, 'no single-source user in the demo data to check the hidden case with');
    await visit(s, `/activity?days=0&user_id=${one}`);
    await until(async () => (await page.$$eval('main table tbody tr', (r) => r.length)) > 0, 'that person\u2019s plays');
    eq(await offered(), null, 'the filter is still there for a history with one tracker in it');
    // And the slot it would have gone in leaves no gap behind it in the filter bar.
    const slot = await page.$eval('.filters .seg-slot', (e) => ({ kids: e.children.length, display: getComputedStyle(e).display }));
    eq(slot, { kids: 0, display: 'none' }, 'the empty filter slot is still taking space');
  });
  await journey('activity can be asked about several people at once', async () => {
    await visit(s, '/activity?days=0');
    const names = sql("select coalesce(u.name, p.user_name) from playbacks p left join users u on u.id = p.user_id group by p.user_id order by count(*) desc limit 2").split('\n').filter(Boolean);
    assert(names.length === 2, 'need two people in the demo data');
    await page.evaluate(() => document.querySelector('.filters [aria-label="User"]').click());
    await until(() => page.$('.fui-combobox__pop:not([hidden]) .fui-combobox__option'), 'the user dropdown to open');
    // The button says what is on, so it is what tells us a tick has landed. Watching the address
    // instead would be satisfied by the *first* tick when the second is what we are waiting for.
    const label = () => page.$eval('.filters [aria-label="User"] .fui-combobox__label', (e) => e.textContent.trim());
    await page.evaluate((t) => [...document.querySelectorAll('.fui-combobox__pop:not([hidden]) .fui-combobox__option')].find((o) => o.textContent.trim() === t).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), names[0]);
    await until(async () => (await label()) === names[0], `${names[0]} to be the one on`);
    await page.evaluate((t) => [...document.querySelectorAll('.fui-combobox__pop:not([hidden]) .fui-combobox__option')].find((o) => o.textContent.trim() === t).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), names[1]);
    await until(async () => (await label()) === `${names[0]} +1`, `${names[1]} to join them`);
    await until(async () => {
      const seen = await page.$$eval('main table tbody tr td:first-child', (tds) => [...new Set(tds.map((t) => t.textContent.trim()))]);
      return seen.length > 0 && seen.every((w) => names.some((n) => w.endsWith(n)));
    }, 'the list to narrow to those two');
    eq(await label(), `${names[0]} +1`);
    // The cell may hold an avatar before the name, and that avatar is a letter when there is no
    // picture, so the text reads "alex" or "Aalex" depending on the person.
    const who = await page.$$eval('main table tbody tr td:first-child', (tds) => [...new Set(tds.map((t) => t.textContent.trim()))]);
    assert(who.length && who.every((w) => names.some((n) => w.endsWith(n))), `somebody else's play is listed: ${who.join()}`);
    assert(names.every((n) => who.some((w) => w.endsWith(n))), `expected both ${names.join(' and ')}, got ${who.join()}`);
  });
  // ---- Rebuilt 2026-09-25 after a bad edit destroyed eleven checks: the two searches and the
  // outbound one from fragments of the originals, the rest written afresh against the pages
  // themselves. This is also when the suite got a repository of its own.
  await journey('Ctrl+Space opens search in the menu, not a dialog; a misspelt title is found; Enter opens it', async () => {
    await visit(s, '/'); await page.keyboard.down('Control'); await page.keyboard.press('Space'); await page.keyboard.up('Control');
    // 2.2.0: search is part of the menu it grows out of (or of the page), never a dialog over everything.
    await until(() => page.$('.fui-desktop-nav .fui-search'), 'the search inside the menu');
    eq(await page.$('.fui-modal__overlay'), null, 'search opened as a dialog');
    // Focused, not merely present: `type` goes to whatever has the focus, so an input that exists
    // but has not been focused yet swallows the query into the page behind it.
    await until(() => page.evaluate(() => document.activeElement?.classList.contains('fui-search__input')), 'the search to take the focus');
    await page.keyboard.type('rookry');
    // Scoped to the search's own list: "The Rookery" is on the dashboard beside it, so
    // looking at the whole page is satisfied before the search has run at all.
    await until(() => page.$eval('.fui-search__list', (e) => e.textContent.includes('The Rookery')).catch(() => false), 'a result for “rookry”');
    await page.keyboard.press('Enter');
    await until(() => /\/items\//.test(page.url()), 'Enter to open the title');
  });
  await journey('Ctrl+Space finds an actor by a misspelt name under “Cast and crew”; Enter opens their page', async () => {
    await visit(s, `/items/${series}?days=0`); const who = await page.$eval('.cast-person .cast-name', (e) => e.textContent.trim());
    const words = who.split(/\s+/).filter((w) => /^[A-Za-z]+$/.test(w)); const last = words[words.length - 1]; assert(last && last.length >= 5, `unexpected cast name “${who}”`);
    // One slip, and the slip the matcher is built for: two adjacent letters swapped. Dropping a
    // letter instead is more than one slip from the name, so not finding it would be correct.
    const typo = last.slice(0, -2) + last.slice(-1) + last.slice(-2, -1);
    await page.keyboard.down('Control'); await page.keyboard.press('Space'); await page.keyboard.up('Control');
    // Focused, not merely present: `type` goes to whatever has the focus, so an input that exists
    // but has not been focused yet swallows the query into the page behind it.
    await until(() => page.evaluate(() => document.activeElement?.classList.contains('fui-search__input')), 'the search to take the focus');
    await page.keyboard.type(typo);
    // The page beside the search is the title's own and the actor's name is in its cast row, so
    // only the search's own list counts as having found them.
    // `last` has to be handed to the callback: it runs in the page, where a variable from here does
    // not exist, and a ReferenceError inside a poll looks exactly like "not ready yet".
    await until(() => page.$eval('.fui-search__list', (e, n) => e.textContent.includes(n), last).catch(() => false), `a person for \u201c${typo}\u201d`);
    // Read from the search, not from the page: the title beside it has this actor in its cast
    // row and the words "Cast and crew" above it, so the whole document proves nothing here. This
    // check passed on that for as long as it looked at `document.body`.
    const found = await page.$eval('.fui-search__list', (e) => e.innerText);
    assert(/Cast and crew/i.test(found), `no “Cast and crew” group in the results: ${found.slice(0, 120)}`);
    assert(found.includes(last), `${last} is not among the results for “${typo}”: ${found.slice(0, 120)}`);
    await page.keyboard.press('Enter'); await until(() => /\/people\//.test(page.url()), 'Enter to open the person');
  });
  await journey('settings: the outbound card lists every destination with its switch, and no key or path', async () => {
    await visit(s, '/settings/system'); await page.waitForSelector('#outbound .out-row');
    const text = await page.$eval('#outbound', (e) => e.innerText);
    for (const want of ['Your Jellyfin server', 'what is my IP', 'DB-IP', 'Sonarr', 'Radarr', 'Seerr']) assert(text.includes(want), `${want} is not listed under outbound connections`);
    for (const secret of ['qa-secret-api-key', 'qa-sonarr-key', 'qa-radarr-key', 'qa-seerr-key']) assert(!text.includes(secret), `a key is on the outbound card: ${secret}`);
    assert(!/\/sonarr\b/.test(text), 'a base path is on the outbound card; hosts only');
    const states = await page.$$eval('#outbound .out-state', (els) => els.map((e) => e.textContent.trim()));
    assert(states.includes('Always on'), 'Jellyfin is not marked as always on');
    assert(states.includes('Off'), 'nothing is marked off, though the lookup and the download are both off here');
    assert(/switched on/.test(text), 'the card does not count what is switched on');
  });
  await journey('settings: a card each for Jellystat, Streamystats and Tautulli, each with its own steps and drop zone', async () => {
    await visit(s, '/settings/import'); await page.waitForSelector('#import-jellystat .dropzone');
    await page.waitForSelector('#import-streamystats .dropzone');
    await page.waitForSelector('#import-tautulli .dropzone');
    const tt = await page.$eval('#import-tautulli', (e) => e.innerText);
    assert(/Drop your Tautulli backup here/.test(tt) && /Backup Database/.test(tt), 'the Tautulli card does not say where its backup comes from');
    // Backup Database saves the file on Tautulli's own machine, nothing reaches the browser: the card says where to find it
    // (its backups folder, /config with Docker), which file to take, and that it has to be copied over. 2.2.0 said "download".
    assert(!/Download the newest backup/.test(tt), 'the Tautulli card still says the backup downloads');
    assert(/backups/.test(tt) && /\/config/.test(tt), 'the Tautulli card does not say where Tautulli saves the backup');
    assert(/tautulli\.backup-/.test(tt) && /config\.backup-/.test(tt), 'the Tautulli card does not say which file to take, and which to leave');
    assert(/[Cc]opy/.test(tt), 'the Tautulli card does not say to copy the file to this computer');
    eq(await page.$eval('#import-file-tautulli', (e) => e.accept), '.db,.zip,application/zip', 'the Tautulli card takes the database or its zip');
    const card = async (id) => page.$eval(`#${id}`, (e) => e.innerText);
    const js = await card('import-jellystat'), ss = await card('import-streamystats');
    assert(/Drop your Jellystat backup here/.test(js), 'the Jellystat card has no drop zone');
    assert(/Drop your Streamystats backup here/.test(ss), 'the Streamystats card has no drop zone');
    assert(/Backup & Import/.test(ss) && /Download Backup/.test(ss), 'the Streamystats card does not say where its backup comes from');
    assert(!/Streamystats/.test(js), 'the Jellystat card mentions the other tracker');
    assert(/counted twice/.test(ss), 'the Streamystats card does not say that importing both is safe');
    const ids = await page.$$eval('.import-cols input[type=file]', (els) => els.map((e) => e.id));
    assert(new Set(ids).size === ids.length && ids.length === 3, `expected three separate file inputs, got ${ids.join()}`);
  });
  await journey('an empty "Now playing" still shows its box', async () => {
    // For somebody who may only see their own plays there is nothing playing (the demo's two
    // streams are other people's), and the block has to stay and say so. A section that vanishes
    // when it is empty is how a dashboard ends up rearranging itself under the reader.
    const mine = await open(process.env.USER_TOKEN, 1440, 900);
    try {
      await visit(mine, '/');
      assert(await mine.page.$('.np-section'), 'the "Now playing" section is gone rather than empty');
      eq(await mine.page.$eval('.np-section .section-title', (e) => e.textContent.replace(/[0-9]/g, '').trim()), 'Now playing');
      eq(await mine.page.$eval('.np-section .np-empty', (e) => e.textContent.trim()), 'Nothing is playing right now.');
      assert(await mine.page.$eval('.np-section', (e) => e.getBoundingClientRect().height > 20), 'the box is there but has no height');
      assert(!mine.problems.length, mine.problems.join('\n'));
    } finally { await mine.close(); }
  });
  await journey('Now playing opens at the size it will have: nothing playing is the quiet box at once, and streams are as many placeholders', async () => {
    // The answer is held back, so what the page starts on is what is measured; then it is let through.
    for (const [token, playing] of [[process.env.USER_TOKEN, 0], [process.env.ADMIN_TOKEN, 2]]) {
      const t = await open(token, 1440, 900);
      try {
        let held = [];
        await t.page.evaluateOnNewDocument(() => { window.WebSocket = class { constructor() { throw new Error('no socket in this check'); } }; });
        await t.page.setRequestInterception(true);
        t.page.on('request', (r) => { if (held && new URL(r.url()).pathname === '/api/now-playing') held.push(r); else r.continue(); });
        const look = () => t.page.$eval('.np-section', (e) => ({ cards: e.querySelectorAll('.np').length, waiting: e.querySelectorAll('.fui-skeleton').length > 0, empty: !!e.querySelector('.np-empty'), height: Math.round(e.getBoundingClientRect().height) }));
        const holds = async (what) => {
          await until(() => held.length, 'the page to ask what is playing');
          const before = await look();
          eq([before.cards, before.waiting, before.empty], [playing, playing > 0, !playing], `${what}: what it starts on`);
          const mine = held; held = null; mine.forEach((r) => r.continue());
          await until(() => t.page.evaluate((n) => !document.querySelector('.np-section .fui-skeleton') && document.querySelectorAll('.np-section .np').length === n, playing), 'the answer drawn');
          const after = await look();
          // A row of details more or less is the stream's own (a conversion, a second line of badges); a whole card is not.
          assert(Math.abs(after.height - before.height) <= (playing ? 26 : 0), `${what}: the section went from ${before.height} to ${after.height} px`);
        };
        await t.page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
        await holds('a page just opened');
        // And come back to from another page, without loading the app again.
        await t.page.evaluate(() => document.querySelector('a[href="/changelog"]').click());
        await until(() => new URL(t.page.url()).pathname === '/changelog', 'the Patch notes');
        held = [];
        await t.page.evaluate(() => document.querySelector('a[href="/"]').click());
        await holds('come back to');
      } finally { await t.close(); }
    }
  });
  await journey('a page of figures holds still when its figures arrive: placeholder tiles are as tall, as wide and as many as the real ones, and nothing above them moves', async () => {
    // Every answer but who is signed in is held until the placeholders have been measured.
    const ids = await realIds();
    const pages = [`/users/${ADMIN}?days=0`, `/users/${ids.user}?days=0`, `/items/${ids.title}?days=0`, `/people/${ids.person}?days=0`, `/libraries/${ids.library}?days=0`, '/?days=0', '/together?days=0', '/pipeline', '/security?days=0', '/server/health'];
    const moved = [];
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      const t = await open(process.env.ADMIN_TOKEN, width, height);
      try {
        let held = null;
        await t.page.setRequestInterception(true);
        t.page.on('request', (r) => { const p = new URL(r.url()).pathname; if (held && p.startsWith('/api/') && !/^\/api\/(status|auth\/me|img\/|summary)/.test(p)) held.push(r); else r.continue(); });
        const look = () => t.page.evaluate(() => {
          const at = (e) => { const r = e.getBoundingClientRect(); return { top: Math.round((r.top + scrollY) * 10) / 10, height: Math.round(r.height * 10) / 10 }; };
          const grid = document.querySelector('main .fui-stat-tile__grid:not(.fui-stat-tile__grid--quiet)');
          const bar = document.querySelector('main .filters, main .filter-bar, main .profile-alltime + *');
          return grid && { grid: at(grid), tiles: [...grid.children].map((e) => at(e).height), bar: bar && at(bar).top, waiting: !!grid.querySelector('.fui-skeleton') };
        });
        for (const path of pages) {
          held = [];
          await t.page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
          await until(async () => { const l = await look(); return l && l.waiting; }, `${path} to show its placeholder tiles`);
          await t.page.evaluate(() => document.fonts.ready.then(() => 0));
          const before = await look(), mine = held; held = null; mine.forEach((r) => r.continue());
          await until(() => t.page.evaluate(() => !document.querySelector('main .fui-skeleton')), `${path} to fill`);
          // …its pictures too, here or known not to be: a library without one took its header 42 px up, but only a moment later.
          await until(() => t.page.evaluate(() => [...document.querySelectorAll('main header img, main .fui-page-header img')].every((i) => i.complete)), `${path}'s pictures`); await wait(120);
          const after = await look();
          const say = (what, x, y) => moved.push(`${width} px ${path.replace(/1:[0-9a-f]{32}/, ':id')}: ${what} ${JSON.stringify(x)} → ${JSON.stringify(y)}`);
          if (before.tiles.length !== after.tiles.length) say('tiles', before.tiles.length, after.tiles.length);
          // A hint may need two lines on a phone, which nobody knows before it is here; on a desktop none does.
          else if (width > 600 ? Math.abs(before.grid.height - after.grid.height) > 0.5 : Math.min(...before.tiles) !== Math.min(...after.tiles)) say('tile heights', before.tiles, after.tiles);
          // A title's and a credited person's hero is as tall as what is written in it, which only the answer knows.
          if (width > 600 && !/^\/(items|people)\//.test(path) && Math.abs(before.grid.top - after.grid.top) > 0.5) say('the tiles’ top', before.grid.top, after.grid.top);
          if (width > 600 && path.startsWith('/users/') && Math.abs(before.bar - after.bar) > 0.5) say('what is under them', before.bar, after.bar);
        }
      } finally { await t.close(); }
    }
    assert(!moved.length, moved.join('\n'));
  });
  await journey('the recap waits in its own shape: its name, its cards, its wave and its first two chapters stand where they will once the year is here', async () => {
    const t = await open(process.env.ADMIN_TOKEN, 1440, 1000), moved = [];
    try {
      // Nothing that moves by itself: what is measured is where things stand.
      await t.page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      let held = null; await t.page.setRequestInterception(true);
      t.page.on('request', (r) => { if (held && new URL(r.url()).pathname === '/api/recap') held.push(r); else r.continue(); });
      const look = () => t.page.evaluate(() => {
        const top = (e) => (e ? Math.round((e.getBoundingClientRect().top + scrollY) * 10) / 10 : null), [first, second] = document.querySelectorAll('.rc-chapter');
        return { ...Object.fromEntries(['.rc-hero-title', '.rc-hero-line', '.rc-hero-actions', '.rc-fan', '.rc-wave'].map((q) => [q, top(document.querySelector(q))])), 'the first chapter': top(first), 'the second chapter': top(second) };
      });
      for (const [width, height] of [[1440, 1000], [390, 844]]) {
        await t.page.setViewport({ width, height }); held = [];
        await t.page.goto(`${BASE}/recap?year=2025`, { waitUntil: 'domcontentloaded' });
        await until(() => held.length, 'the year to be asked for'); await until(() => t.page.evaluate(() => document.querySelector('main .fui-skeleton, main [class*="skeleton"]')?.getClientRects().length), 'the placeholder');
        await t.page.evaluate(() => document.fonts.ready.then(() => 0)); await wait(300);
        const before = await look();
        // The wave waits in grey: in the year's own colour it would be hours that nobody watched.
        const coloured = await t.page.evaluate(() => { const probe = document.createElement('i'); probe.style.color = 'var(--single)'; document.body.append(probe); const single = getComputedStyle(probe).color; probe.remove(); return [...document.querySelectorAll('.rc-wave-bar')].filter((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).fill].includes(single)).length; });
        if (coloured) moved.push(`${width} px: ${coloured} bars of the wave in the colour of hours watched, while waiting`);
        const mine = held; held = null; mine.forEach((r) => r.continue());
        await until(() => t.page.$('.rc-hero-actions .rc-play'), 'the year'); await until(() => t.page.evaluate(() => [...document.querySelectorAll('.rc-fan img, .rc-hero img')].every((i) => i.complete)), 'its pictures'); await wait(600);
        const after = await look();
        for (const part of Object.keys(after)) if (before[part] === null || after[part] === null || Math.abs(before[part] - after[part]) > 4) moved.push(`${width} px: ${part} at ${before[part]}, then at ${after[part]}`);
      }
      eq(moved, []); eq(t.problems, []);
    } finally { await t.close(); }
  });
  await journey('another range moves the page into it: nothing dims or blinks, the columns slide to their new places, figures keep their units steady, and nothing beside them shifts', async () => {
    for (const reduced of [false, true]) {
      const t = await open(process.env.ADMIN_TOKEN, 1440, 900, null, { harness: true });
      try {
        const { page: p } = t;
        await p.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
        await visit(t, '/?days=30');
        await until(() => p.$('.chart-card .chart-plot path'), 'the Activity chart');
        await wait(1500);
        const film = (label) => p.evaluate(async (label) => {
          const view = document.querySelector('#content .stack'), shots = [];
          const card = [...document.querySelectorAll('.chart-card')].find((e) => e.querySelector('.chart-plot'));
          const look = () => {
            const chart = [...document.querySelectorAll('.chart-card')].find((e) => e.querySelector('.chart-plot')), tiles = [...document.querySelectorAll('.fui-stat-tile__grid')][0];
            shots.push({
              opacity: Number(getComputedStyle(document.querySelector('#content .stack')).opacity),
              // A part slotted in again (what is downloading) must not fade in from nothing.
              least: Math.min(1, ...[...document.querySelectorAll('#content .stack .fui-card__body > div')].map((e) => Number(getComputedStyle(e).opacity))),
              tiles: [...tiles.children].map((e) => { const r = e.getBoundingClientRect(); return [r.top + scrollY, r.height].map(Math.round).join('+'); }).join(' '),
              bars: chart ? [...chart.querySelectorAll('.chart-plot path')].filter((e) => !e.hasAttribute('opacity')).map((e) => Math.round(Number(e.getAttribute('d').match(/^M(-?[\d.]+)/)[1]))).join(' ') : '',
              said: tiles.querySelector('.fui-stat-tile__value').textContent.length,
            });
          };
          [...document.querySelectorAll('.filters-bar button')].find((b) => b.textContent.trim() === label).click();
          const t0 = performance.now();
          while (performance.now() - t0 < 2600) { look(); await new Promise((r) => requestAnimationFrame(r)); }
          return { shots, card: !!card, view: !!view, end: [...document.querySelectorAll('.chart-card')].find((e) => e.querySelector('.chart-plot')).querySelector('.chart-plot svg').innerHTML.length, leaving: document.querySelectorAll('.chart-plot path[opacity], .figure__ghost').length };
        }, label);
        for (const label of ['7d', '90d', '1y', 'All', '30d']) {
          const { shots, leaving } = await film(label), what = `${label}${reduced ? ', reduced motion' : ''}`;
          eq(Math.min(...shots.map((x) => x.opacity)), 1, `${what}: the page dimmed`);
          eq(Math.min(...shots.map((x) => x.least)), 1, `${what}: a card blinked`);
          eq(new Set(shots.map((x) => x.tiles)).size, 1, `${what}: the tiles moved: ${[...new Set(shots.map((x) => x.tiles))].join(' | ')}`);
          const places = new Set(shots.map((x) => x.bars).filter(Boolean)).size;   // none yet: looked at between being put in and being drawn, which is never painted
          assert(reduced ? places <= 2 : places > 5, `${what}: the columns stood in ${places} different places on their way`);
          eq(leaving, 0, `${what}: something that was leaving is still there`);
        }
        // The figure itself: the hours it had and the hours it has are the same letters, moved and not swapped.
        const figure = await p.evaluate(async () => {
          const { h, render, StatTile } = await import('/assets/js/qa.js');
          const at = document.querySelector('#content'), put = async (value) => { const { box: g } = render(h(StatTile, { label: 'A figure in a check', value }), at); at.prepend(g); await new Promise((r) => setTimeout(r, 0)); return g; };
          (await put('39h 55m')).remove();
          const g = await put('6d 14h'), v = g.querySelector('.fui-stat-tile__value');
          // What is laid over the figure is drawn from attributes: the page says the figure once.
          const drawn = (e) => [...e.querySelectorAll('[data-char]')].map((c) => c.dataset.char).join('').trim();
          const unit = [...v.querySelectorAll('.figure__piece')].find((e) => drawn(e) === 'h'), moving = unit ? unit.getAnimations().length : 0;
          const out = { said: (v.querySelector('.fm-odometer__said') || v).textContent, moving, ghosts: [...v.querySelectorAll('.figure__ghost')].map(drawn) };
          const w0 = v.getBoundingClientRect().width; await new Promise((r) => setTimeout(r, 1600));
          out.steady = Math.abs(v.getBoundingClientRect().width - w0) < 0.5; out.left = v.querySelectorAll('.figure__ghost').length; g.remove();
          return out;
        });
        eq(figure, reduced ? { said: '6d 14h', moving: 0, ghosts: [], steady: true, left: 0 } : { said: '6d 14h', moving: 1, ghosts: ['55', 'm'], steady: true, left: 0 }, 'a figure going from 39h 55m to 6d 14h');
        assert(!t.problems.length, t.problems.join('\n'));
      } finally { await t.close(); }
    }
  });
  await journey('a play opens its details with a timeline; Esc closes it and keeps the page', async () => {
    // The newest plays are the two running now, which finstats recorded itself, so they have a
    // timeline. Imported plays cannot have one, and the modal says which it is looking at.
    await visit(s, '/activity?days=0');
    const before = page.url();
    await page.evaluate(() => document.querySelector('main table tbody tr').click());
    await page.waitForSelector('[role="dialog"] .play-modal', { timeout: 8000 });
    await until(async () => (await page.$eval('.play-modal', (e) => e.innerText)).includes('Watched'), 'the details to load');
    const text = await page.$eval('.play-modal', (e) => e.innerText);
    assert(/Recorded by FinStats/.test(text), `expected a play FinStats recorded: ${text.slice(0, 120)}`);
    const rows = await page.$$eval('.play-modal .timeline .tl-row', (r) => r.map((x) => x.innerText.replace(/\s+/g, ' ').trim()));
    assert(rows.length >= 1, 'a play finstats recorded has no timeline');
    assert(rows.some((r) => /Started/.test(r)), `no "Started" in the timeline: ${rows.join(' | ')}`);
    // Esc closes the overlay and stops there: `shell.js` handles Escape globally and would step back.
    await page.keyboard.press('Escape');
    await until(async () => !(await page.$('[role="dialog"] .play-modal')), 'Escape to close the play details');
    eq(page.url(), before, 'Escape left the page as well as the modal');
    assert(await page.$('main table tbody tr'), 'the list under the modal is gone');
    // The other branch: an imported play has no timeline, and says why in the tracker's own name.
    await visit(s, '/activity?days=0&source=jellystat');
    await page.evaluate(() => document.querySelector('main table tbody tr').click());
    await page.waitForSelector('[role="dialog"] .play-modal', { timeout: 8000 });
    const imported = await until(async () => {
      const t = await page.$eval('.play-modal', (e) => e.innerText);
      return t.includes('Watched') ? t : false;
    }, 'the imported play\u2019s details to load');
    assert(/Imported from Jellystat/.test(imported), 'an imported play does not say where it came from');
    assert(/one row per play/.test(imported), `no explanation for the missing timeline: ${imported.slice(0, 160)}`);
    await page.keyboard.press('Escape');
    await until(async () => !(await page.$('[role="dialog"] .play-modal')), 'the modal to close');
  });
  await journey('every group in Patch notes is headed by its series title', async () => {
    await visit(s, '/changelog');
    await page.waitForSelector('.cl-series-head');
    const order = await readAll(page);
    const heads = await page.$$eval('.cl-series-head', (e) => e.length);
    eq(heads, seriesOf(order).length, 'the series headed, of those there are');
    const titles = await page.$$eval('.cl-series-about', (e) => e.map((x) => x.textContent.trim()));
    // An x.y.0 entry opens with a short title line and a Rust test insists on it, so every series
    // has a headline to be known by. A series headed by nothing is a series nobody can find.
    eq(titles.length, heads, 'a series is missing its title');
    assert(titles.every((t) => t.length > 2), `an empty series title: ${JSON.stringify(titles)}`);
    assert(new Set(titles).size === titles.length, `two series share a title: ${JSON.stringify(titles)}`);
  });
  await journey('patch notes: a release made over several days shows both ends, and every group has its own mark', async () => {
    // The list of versions says of each release when it was begun; the first answer tells only the newest two.
    const { versions } = (await call('/api/changelog')).json;
    const spans = versions.filter((r) => r.started);
    assert(spans.length, 'no release in the shipped notes spans several days, so nothing here is tested');
    await visit(s, '/changelog');
    await page.waitForSelector('.cl-release');
    await readAll(page);
    for (const r of spans) {
      const shown = await page.$eval(`.cl-release[data-version="${r.version}"] .cl-date`, (e) => e.textContent);
      // Both days must be on screen, whatever the locale writes around them.
      for (const day of [r.started, r.date]) {
        const n = String(Number(day.slice(8)));
        assert(new RegExp(`\\b${n}\\b`).test(shown), `${r.version} is dated "${shown}", missing ${day}`);
      }
    }
    // A group the page does not know falls back to Changed's look; each kind must have its own.
    const kinds = await page.$$eval('.cl-kind', (e) => e.map((x) => [x.textContent.trim(), x.className]));
    const seen = new Set(kinds.map(([k]) => k));
    for (const k of ['Performance', 'Stability']) assert(seen.has(k), `no ${k} group on the page`);
    const wrong = kinds.filter(([k, cls]) => !cls.split(' ').includes(`cl-${k.toLowerCase()}`));
    eq([...new Set(wrong.map(([k]) => k))], [], 'groups drawn with another kind’s mark');
  });
  await journey('patch notes: every note is one row, its kind named beside it with that kind’s icon', async () => {
    await visit(s, '/changelog');
    await page.waitForSelector('.cl-items li');
    await readAll(page);
    // Zen's release notes are the model: no bullets and no cards, a kind's name in its own column before
    // every line, so a reader skimming for what was fixed reads one column straight down.
    const rows = await page.$$eval('.cl-items li', (els) => els.map((li) => {
      const tag = li.querySelector(':scope > .cl-tag');
      const text = li.querySelector(':scope > .cl-text');
      const kind = li.closest('.cl-group')?.querySelector('.cl-kind')?.textContent.trim();
      return {
        kind, tag: tag?.textContent.trim(), cls: tag?.className || '', icon: !!tag?.querySelector('svg'),
        bullet: getComputedStyle(li).listStyleType, side: tag && text ? text.getBoundingClientRect().left - tag.getBoundingClientRect().left : 0,
        left: text?.getBoundingClientRect().left,
      };
    }));
    assert(rows.length > 50, `only ${rows.length} notes on the page`);
    const bad = rows.filter((r) => r.tag !== r.kind || !r.icon || !r.cls.split(' ').includes(`cl-${(r.kind || '').toLowerCase()}`));
    eq(bad.slice(0, 3), [], 'a note without its kind and icon beside it');
    eq([...new Set(rows.map((r) => r.bullet))], ['none'], 'notes are still bulleted');
    assert(rows.every((r) => r.side > 40), 'the kind does not stand to the left of its note');
    // One column: every note's text starts at the same place, whatever kind it is.
    eq(new Set(rows.map((r) => Math.round(r.left))).size, 1, 'the notes do not start in one column');
    // A card per series is gone: the page is one sheet, as Zen's is.
    // (A hairline between two series is a rule on the sheet, not a card: a card has sides.)
    const boxed = await page.$$eval('.cl-series', (e) => e.filter((x) => {
      const c = getComputedStyle(x);
      return parseFloat(c.borderLeftWidth) > 0 || parseFloat(c.borderRightWidth) > 0 || c.backgroundColor !== 'rgba(0, 0, 0, 0)';
    }).length);
    eq(boxed, 0, 'a series is still drawn as a card');
  });
  await journey('patch notes print no raw Markdown: emphasis is drawn, not shown as asterisks or link syntax', async () => {
    await visit(s, '/changelog');
    await page.waitForSelector('.cl-items li');
    const order = await readAll(page);
    const raw = await page.$$eval('.cl-items li, .cl-summary', (els) => els
      .map((e) => [e.closest('.cl-release')?.dataset.version, e.textContent])
      .filter(([, t]) => /\*|\]\(|`/.test(t)));
    eq(raw.map(([v, t]) => `${v}: ${t.slice(0, 90)}`), [], 'notes show Markdown the page does not draw');
    eq(await drawnOf(page), order, 'the releases looked at');
    assert(await page.$('.cl-items em'), 'no italic is drawn anywhere, though the notes use it');
  });
  at = 2;   // a cut: the patch notes open a page of their own
  await journey('patch notes: every series stands open, and the version list reaches any release', async () => {
    await visit(s, '/changelog');
    await page.waitForSelector('.cl-toc-ver');
    // 1.6.0 removed the folds: content stays visible and the list of versions is how you get about.
    eq(await page.$$eval('details, summary', (e) => e.length), 0, 'the patch notes fold again');
    // The list names every version there is from the start, drawn or not; read to its end, the page holds each of them.
    const listed = await page.$$eval('.cl-toc-ver', (e) => e.map((x) => x.textContent.trim()));
    assert(listed.length > 10, `only ${listed.length} versions listed`);
    eq(listed, await readAll(page), 'the version list is not the versions there are');
    eq(await drawnOf(page), listed, 'the version list and the releases on the page disagree');
    const shut = await page.$$eval('.cl-series-body', (e) => e.filter((x) => getComputedStyle(x).display === 'none').length);
    eq(shut, 0, 'a series is closed');
    eq(await page.$$eval('.cl-series-body', (e) => e.length), seriesOf(listed).length, 'the series on the page');
    // And clicking one reaches it, with the whole page drawn: the way there is a slide (going to one not drawn yet is
    // the next journey's). Two cases, because they end differently: one well down the page, which lands at the top, and
    // the oldest of all, which cannot: there is less than a screen of content after it, so the page runs out of scroll
    // and it settles wherever the bottom allows.
    await page.evaluate(() => scrollTo(0, 0));
    const where = (v) => page.$eval(`.cl-release[data-version="${v}"]`, (e) => e.getBoundingClientRect().top);
    // Wait for the scroll to stop, not for a guessed duration: it is smooth, and the jump to a
    // release sixty entries down takes longer than any number worth hard-coding.
    const click = async (v) => {
      await page.evaluate((x) => [...document.querySelectorAll('.cl-toc-ver')].find((b) => b.textContent.trim() === x).click(), v);
      await page.evaluate(() => new Promise((done) => {
        let last = -1, still = 0, waited = 0;
        const tick = () => {
          if (window.scrollY === last) { if (++still > 3) return done(); } else { still = 0; last = window.scrollY; }
          if ((waited += 60) > 6000) return done();
          setTimeout(tick, 60);
        };
        tick();
      }));
    };
    const deep = listed[Math.floor(listed.length * 0.6)];
    assert((await where(deep)) > 600, `${deep} was already in view, so scrolling to it proves nothing`);
    await click(deep);
    const landed = await where(deep);
    // `.cl-release { scroll-margin-top: 14px }` is where it is meant to land.
    assert(landed > -40 && landed < 120, `clicking ${deep} did not bring it to the top (top ${Math.round(landed)})`);
    const oldest = listed[listed.length - 1];
    await click(oldest);
    const seen = await page.evaluate((v) => {
      const r = document.querySelector(`.cl-release[data-version="${v}"]`).getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, h: window.innerHeight };
    }, oldest);
    assert(seen.top < seen.h && seen.bottom > 0, `the oldest release, ${oldest}, is not on screen after clicking it (top ${Math.round(seen.top)} of ${seen.h})`);
  });
  await journey('patch notes open on the newest releases and draw the rest as they are read: every release once and in order, nothing folded, no skeleton left standing', async () => {
    const { versions, releases } = (await call('/api/changelog')).json, order = versions.map((v) => v.version);
    const requests = asked(page);
    try {
      await page.goto('about:blank');   // the journey before left the page on a version: from there this address is a step within it
      await visit(s, '/changelog');
      await page.waitForSelector(REL);
      eq(await drawnOf(page), releases.map((r) => r.version), 'what the page opens on is the first answer');
      eq(requests, [''], 'the page asked for more than its first answer before anything was read');
      // The frame is whole from the start: every version in the list beside the notes, one block for what is not told.
      eq(await page.$$eval('.cl-toc-ver', (e) => e.map((x) => x.textContent.trim())), order, 'the list of versions');
      eq((await page.$$('.cl-gap')).length, 1, 'blocks standing for what is not told yet');
      // It is not a loading page: visit() waits for skeletons to go, and the page audit calls one that stays a fault.
      eq((await page.$$('main .fui-skeleton')).length, 0, 'a skeleton is left on a page that has loaded');
      eq(await audit(page), [], 'what the page audit says of a page that has drawn a part of its notes');
      eq(await page.$$eval('details, summary, [aria-expanded]', (e) => e.filter((x) => x.closest('.cl-page')).length), 0, 'something on the page folds');
      // Read down a screen at a time: each stretch is there before the reader is.
      const nodes0 = await page.$$eval('.cl-page *', (e) => e.length);
      eq(await readAll(page), order);
      eq(await drawnOf(page), order, 'every release once, in order');
      eq((await page.$$('.cl-gap')).length, 0, 'a block is left when everything is told');
      assert(requests.length > 4 && requests.length < 40, `the notes came in ${requests.length} answers`);
      assert(requests.slice(1).every((q) => /^\?from=[\d.]+&limit=\d+$/.test(q)), `an odd request: ${requests.join(' ')}`);
      eq(new Set(requests).size, requests.length, `a chunk was asked for twice: ${requests.join(' ')}`);
      const inSeries = await page.$$eval('.cl-series', (e) => e.every((x) => [...x.querySelectorAll('.cl-release')].every((a) => a.dataset.version.startsWith(x.dataset.key + '.'))));
      assert(inSeries, 'a release was drawn under another series');
      eq(await page.$$eval('.cl-series', (e) => e.map((x) => x.dataset.key)), seriesOf(order), 'the series, once each and in order');
      const nodes1 = await page.$$eval('.cl-page *', (e) => e.length);
      assert(nodes0 * 3 < nodes1, `the page opened on ${nodes0} of its ${nodes1} elements: that is most of it at once`);
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { requests.stop(); }
  });
  await journey('patch notes: going to a version far down draws it and not all that lies between, notes put in above it do not move it, the address names it, and a link, a reload and Back open on it', async () => {
    const { versions } = (await call('/api/changelog')).json, order = versions.map((v) => v.version);
    await page.goto('about:blank');
    await visit(s, '/changelog');
    await page.waitForSelector('.cl-toc-ver');
    const press = (v) => page.evaluate((x) => [...document.querySelectorAll('.cl-toc-ver')].find((b) => b.textContent.trim() === x).click(), v);
    const atTop = (v) => async () => { const y = await topOf(page, v); return y > -40 && y < 160; };
    const deep = order[Math.floor(order.length * 0.6)];
    const before = (await drawnOf(page)).length;
    await press(deep);
    await until(() => page.$(`${REL}[data-version="${deep}"]`), `${deep} to be drawn`);
    const [y0, n0] = [await topOf(page, deep), (await drawnOf(page)).length];
    assert(y0 > -40 && y0 < 160, `${deep} is not at the top after the jump (${y0})`);
    // The stretch just above it fills once the page rests, and what is read does not move for it.
    await until(async () => (await drawnOf(page)).length > n0, 'the notes above it to be put in');
    await wait(300);   // a window in which nothing is to move
    eq(await topOf(page, deep), y0, `notes put in above ${deep} moved it`);
    const now = await drawnOf(page);
    assert(now.length < order.length * 0.7 && now.length > before, `${now.length} of ${order.length} releases are drawn after one jump`);
    eq(now, order.filter((v) => now.includes(v)), 'what is drawn is out of order');
    assert((await page.$$('.cl-gap')).length >= 1, 'no block stands for what lies between');
    await until(() => new URL(page.url()).hash === `#v${deep}`, `the address to name ${deep}`);
    // The oldest of all cannot reach the top: it comes into view. Then back up to one already drawn, over stretches that are not.
    await press(order.at(-1));
    await until(() => page.$eval(`${REL}[data-version="${order.at(-1)}"]`, (e) => { const r = e.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; }), 'the oldest release on screen');
    await press(order[1]);
    await until(atTop(order[1]), `${order[1]} back at the top`);
    // A link to a version, a reload on it, and Back to it from another page.
    await page.goto('about:blank');
    await visit(s, `/changelog#v${deep}`);
    await until(atTop(deep), `/changelog#v${deep} to open on it`);
    await page.reload({ waitUntil: 'networkidle2' });
    await until(atTop(deep), 'a reload to open on it again');
    await page.evaluate(() => { const a = document.createElement('a'); a.href = '/licenses'; document.body.append(a); a.click(); });
    await until(async () => new URL(page.url()).pathname === '/licenses' && await page.$('.lic-table'), 'the licences');
    await page.goBack();
    await until(atTop(deep), 'Back to come to the version that was being read');
    // What the address names is looked up in the list and nothing else: nonsense opens the page at its top.
    const requests = asked(page);
    try {
      for (const hash of ['#v9.9.9', '#%E0%A4%A', '#v../../api/status']) {
        await page.goto('about:blank');   // or the new address is a step within the page, which keeps where it was scrolled to
        await visit(s, '/changelog' + hash);
        await page.waitForSelector(REL);
        eq(await page.evaluate(() => scrollY), 0, `${hash} moved the page`);
        assert(!s.problems.length, `${hash}: ${s.problems.join('\n')}`);
      }
      eq(requests.filter(Boolean), [], 'what the address named was sent to the server');
    } finally { requests.stop(); }
  });
  await journey('patch notes on a phone: one bar stays at the top and names the version being read, its arrows step, its sheet jumps to any, and each kind is said once', async () => {
    const p = await open(process.env.ADMIN_TOKEN, 390, 800);
    try {
      const { page } = p;
      // Every version is in the list; the notes of the first fifty are enough to count what the page has drawn by.
      const { versions } = (await call('/api/changelog')).json, order = versions.map((v) => v.version);
      const groupsOf = new Map((await call(`/api/changelog?from=${order[0]}&limit=50`)).json.releases.map((r) => [r.version, r.groups.filter((g) => g.items.length).length]));
      await visit(p, '/changelog');
      await until(() => page.$('.fui-jump-bar__open'), 'the bar');
      await page.waitForSelector(REL);
      const named = () => page.$eval('.fui-jump-bar__label', (e) => e.textContent);
      const at = (v) => topOf(page, v);
      const bar = () => page.$eval('.cl-bar', (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; });
      const shown = (q) => page.$$eval(q, (es) => es.filter((e) => e.getClientRects().length).length);
      eq(await named(), 'v' + order[0], 'the version named first');
      eq(await shown('.cl-toc'), 0, 'the old list of versions is still there');
      eq(await shown('.cl-tag'), 0, 'every note still has its kind beside it');
      // One reading of the page for both: more notes may be drawn between two.
      const [kinds, drawn] = await page.evaluate(() => [[...document.querySelectorAll('.cl-kind')].filter((e) => e.getClientRects().length).length, [...document.querySelectorAll('.cl-release')].map((e) => e.dataset.version)]);
      assert(drawn.length >= 2 && drawn.every((v) => groupsOf.has(v)), `the releases drawn: ${drawn}`);
      eq(kinds, drawn.reduce((n, v) => n + groupsOf.get(v), 0), 'the kinds said, one a group');
      assert(await page.$eval('.fui-jump-bar__step', (b) => b.disabled), 'there is something newer than the newest');
      for (const i of [1, 2, 3]) {
        await (await page.$$('.fui-jump-bar__step'))[1].click();
        // The third is not among the two the page opened on: it is asked for, drawn, and then gone to.
        await until(() => page.$(`${REL}[data-version="${order[i]}"]`), `${order[i]} to be drawn`);
        await settled(() => page.evaluate(() => scrollY));
        eq(await named(), 'v' + order[i], `step ${i}`);
        const [top, bottom] = await bar();
        eq(top, 48, 'the bar stays under the top bar');
        await until(async () => { const y = await at(order[i]); return y >= bottom && y < bottom + 60; }, `${order[i]} to come to rest under the bar`);
      }
      // Scrolled by hand the bar follows: down to a release some way on, which is first read to (it is drawn as it is neared).
      await until(async () => { await page.evaluate(() => { dispatchEvent(new Event('wheel')); scrollBy(0, innerHeight * 0.8); }); return page.$(`${REL}[data-version="${order[8]}"]`); }, `${order[8]} to be drawn on the way down`, 20000);
      await page.evaluate((v) => { dispatchEvent(new Event('wheel')); const r = document.querySelector(`.cl-release[data-version="${v}"]`).getBoundingClientRect(); scrollBy({ top: r.top - 130, behavior: 'instant' }); }, order[8]);
      await until(async () => (await named()) === 'v' + order[8], `the bar to name ${order[8]}`);
      for (const v of [order[20], order[order.length - 1]]) {
        // It slides: nothing scrolls the layer it lies in, which had it jump into place.
        await page.evaluate(() => { window.scrolled = 0; const t0 = performance.now(); (function f() { const o = document.querySelector('.fui-sheet__layer'); if (o) window.scrolled = Math.max(window.scrolled, o.scrollTop); if (performance.now() - t0 < 900) requestAnimationFrame(f); else window.filmed = true; })(); window.filmed = false; });
        await page.click('.fui-jump-bar__open');
        await until(() => page.evaluate(() => window.filmed), 'the sheet to have opened');
        eq(await page.evaluate(() => window.scrolled), 0, 'px the layer under the sheet scrolled while it opened');
        assert(await page.$eval('.fui-jump-bar__row.is-at', (e) => { const r = e.getBoundingClientRect(); return r.top > 0 && r.bottom < innerHeight; }), 'the version being read is out of sight in the sheet');
        await until(() => page.$('.fui-sheet .fui-jump-bar__row.is-at'), 'the sheet, the version being read marked in it');
        eq(await page.$$eval('.fui-jump-bar__row-label', (e) => e.map((x) => x.textContent)), order.map((x) => 'v' + x), 'every version is in the sheet');
        await page.evaluate((x) => [...document.querySelectorAll('.fui-jump-bar__row')].find((b) => b.querySelector('.fui-jump-bar__row-label').textContent === 'v' + x).click(), v);
        await until(async () => !(await page.$('.fui-sheet')), 'the sheet to close');
        await until(() => page.$(`${REL}[data-version="${v}"]`), `${v} to be drawn`);
        await settled(() => page.evaluate(() => scrollY));
        eq(await named(), 'v' + v, 'the version picked is the one named');
        const y = await at(v); assert(y > 100 && y < 800, `${v} is at ${y}`);
      }
      assert((await page.$$('.fui-jump-bar__step')).length === 2 && await page.$$eval('.fui-jump-bar__step', (b) => b[1].disabled), 'there is something older than the oldest');
      // The menu's own sheet rules: a little down and let go it stays, past half its height it goes.
      const pull = async (part) => {
        const sheet = () => page.$eval('.fui-sheet', (e) => Math.round(e.getBoundingClientRect().top));
        await settled(sheet);
        const rest = await sheet(), pill = await page.$eval('.fui-sheet > .fui-sheet__grab', (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, h: e.closest('.fui-sheet').offsetHeight }; });
        await page.mouse.move(pill.x, pill.y); await page.mouse.down(); await page.mouse.move(pill.x, pill.y + pill.h * part / 2); await page.mouse.move(pill.x, pill.y + pill.h * part);
        await wait(200); await page.mouse.up(); await wait(500);
        return rest;
      };
      await page.click('.fui-jump-bar__open');
      await until(() => page.$('.fui-sheet'), 'the sheet again');
      const rest = await pull(0.2);
      eq(await page.$eval('.fui-sheet', (e) => Math.round(e.getBoundingClientRect().top)), rest, 'pulled a little, it is back in its place');
      await pull(0.65);
      await until(async () => !(await page.$('.fui-sheet')), 'pulled past half its height, it goes');
      // A compact desktop has no finger to pull it with: a × in the pill's place.
      await page.setViewport({ width: 1000, height: 760 });
      await visit(p, '/changelog');
      await (await until(() => page.$('.fui-jump-bar__open'), 'the bar on a compact desktop')).click();
      const x = await until(() => page.$('.fui-sheet__head button[aria-label="Close"]'), 'the × of the sheet');
      eq(await page.$$eval('.fui-sheet > .fui-sheet__grab', (g) => g.filter((e) => e.getClientRects().length).length), 0, 'a pill to drag beside the ×');
      await settled(() => page.$eval('.fui-sheet', (e) => Math.round(e.getBoundingClientRect().top)));
      await x.click();
      await until(async () => !(await page.$('.fui-sheet')), 'the × to close it');
      assert(!p.problems.length, p.problems.join('\n'));
    } finally { await p.close(); }
  });
  await journey('patch notes on a phone: the bar steps into releases not drawn yet and its sheet goes to any, drawing only what is gone to', async () => {
    const p = await open(process.env.ADMIN_TOKEN, 390, 800);
    try {
      const { versions } = (await call('/api/changelog')).json, order = versions.map((v) => v.version);
      await visit(p, '/changelog');
      await until(() => p.page.$('.fui-jump-bar__open'), 'the bar');
      await p.page.waitForSelector(REL);
      const named = () => p.page.$eval('.fui-jump-bar__label', (e) => e.textContent);
      const bar = () => p.page.$eval('.cl-bar', (e) => Math.round(e.getBoundingClientRect().bottom));
      eq(await named(), 'v' + order[0], 'the version named first');
      for (const i of [1, 2, 3, 4]) {
        await (await p.page.$$('.fui-jump-bar__step'))[1].click();
        await until(() => p.page.$(`${REL}[data-version="${order[i]}"]`), `${order[i]} to be drawn`);
        await settled(() => p.page.evaluate(() => scrollY));
        eq(await named(), 'v' + order[i], `step ${i}`);
        await until(async () => { const y = await topOf(p.page, order[i]), b = await bar(); return y >= b && y < b + 60; }, `${order[i]} to come to rest under the bar`);
      }
      await p.page.click('.fui-jump-bar__open');
      await until(() => p.page.$('.fui-sheet .fui-jump-bar__row.is-at'), 'the sheet');
      eq(await p.page.$$eval('.fui-jump-bar__row-label', (e) => e.map((x) => x.textContent)), order.map((x) => 'v' + x), 'every version is in the sheet, drawn or not');
      await settled(() => p.page.$eval('.fui-sheet', (e) => Math.round(e.getBoundingClientRect().top)));
      await p.page.evaluate((x) => [...document.querySelectorAll('.fui-jump-bar__row')].find((b) => b.querySelector('.fui-jump-bar__row-label').textContent === 'v' + x).click(), order.at(-1));
      await until(async () => !(await p.page.$('.fui-sheet')), 'the sheet to close');
      await until(() => p.page.$(`${REL}[data-version="${order.at(-1)}"]`), 'the oldest to be drawn');
      await settled(() => p.page.evaluate(() => scrollY));
      eq(await named(), 'v' + order.at(-1), 'the version picked is the one named');
      const y = await topOf(p.page, order.at(-1)); assert(y > 100 && y < 800, `${order.at(-1)} is at ${y}`);
      const drawn = await drawnOf(p.page);
      assert(drawn.length < order.length * 0.7, `${drawn.length} of ${order.length} releases drawn to reach the oldest`);
      eq(drawn, order.filter((v) => drawn.includes(v)), 'what is drawn is out of order');
      assert(!p.problems.length, p.problems.join('\n'));
    } finally { await p.close(); }
  });
  await journey('patch notes: a chunk that cannot be fetched says so where it would be, and Try again draws it', async () => {
    const t = await open(process.env.ADMIN_TOKEN, 1440, 900);
    try {
      let down = true;
      await t.page.setRequestInterception(true);
      t.page.on('request', (r) => (down && r.url().includes('/api/changelog?from=') ? r.abort('failed') : r.continue()));
      await visit(t, '/changelog');
      await t.page.waitForSelector(REL);
      const n = (await drawnOf(t.page)).length;
      await t.page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await until(() => t.page.$('.cl-gap .fui-error button'), 'the block to say it could not load');
      eq((await drawnOf(t.page)).length, n, 'something was drawn from an answer that never came');
      eq((await t.page.$$('.cl-gap .fui-error')).length, 1, 'blocks saying they could not load');
      down = false;
      await t.page.click('.cl-gap .fui-error button');
      await until(async () => (await drawnOf(t.page)).length > n && !(await t.page.$('.fui-error')), 'Try again to draw the notes');
      // The same for a version gone to: the error is where the reader is taken.
      down = true;
      const old = (await call('/api/changelog')).json.versions.at(-1).version;
      await t.page.evaluate((x) => [...document.querySelectorAll('.cl-toc-ver')].find((b) => b.textContent.trim() === x).click(), old);
      await until(() => t.page.$eval('.cl-gap .fui-error', (e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), 'the error on screen after the jump');
      assert(!(await t.page.$(`${REL}[data-version="${old}"]`)), `${old} was drawn though its answer never came`);
      down = false;
      await t.page.click('.cl-gap .fui-error button');
      await until(() => t.page.$(`${REL}[data-version="${old}"]`), `${old} after Try again`);
      const drawn = await drawnOf(t.page), order = (await call('/api/changelog')).json.versions.map((v) => v.version);
      eq(drawn, order.filter((v) => drawn.includes(v)), 'what is drawn after the failures is out of order, or drawn twice');
    } finally { await t.close(); }
  });
  await journey('licences: one window shows whichever licence you pick, and switches between the files a crate carries', async () => {
    await visit(s, '/licenses');
    await page.waitForSelector('.lic-table tbody tr .lic-jump');
    const first = await page.$eval('.lic-view-name', (e) => e.textContent.trim());
    const pick = (i) => page.evaluate((n) => {
      const row = [...document.querySelectorAll('.lic-table tbody tr')][n];
      row.querySelector('.lic-jump').click();
      return row.querySelector('.lic-name').textContent.trim();
    }, i);
    // One window, not one page per licence: picking a component changes what is in it.
    const nameA = await pick(0);
    await until(async () => (await page.$eval('.lic-view-name', (e) => e.textContent.trim())) === nameA, `the window to show ${nameA}`);
    const bodyA = await page.$eval('.lic-body', (e) => e.textContent.slice(0, 400));
    const nameB = await pick(1);
    await until(async () => (await page.$eval('.lic-view-name', (e) => e.textContent.trim())) === nameB, `the window to show ${nameB}`);
    assert((await page.$eval('.lic-body', (e) => e.textContent.slice(0, 400))) !== bodyA, 'the text did not change with the component');
    assert(nameA !== first || nameB !== first, 'the window never left its opening component');
    // A crate that ships several licence files switches between them in place, keeping the window.
    const multi = await page.evaluate(async () => {
      for (const row of [...document.querySelectorAll('.lic-table tbody tr')]) {
        const b = row.querySelector('.lic-jump'); if (!b) continue;
        b.click(); await new Promise((r) => setTimeout(r, 90));
        const tabs = [...document.querySelectorAll('.lic-tabs button')].map((t) => t.textContent.trim()).filter(Boolean);
        if (tabs.length > 1) return { name: row.querySelector('.lic-name').textContent.trim(), tabs };
      }
      return null;
    });
    assert(multi, 'no component in the notice carries more than one licence file, which 250-odd crates should');
    await until(async () => (await page.$eval('.lic-view-name', (e) => e.textContent.trim())) === multi.name, `the window to show ${multi.name}`);
    const one = await page.$eval('.lic-body', (e) => e.textContent.slice(0, 400));
    await page.evaluate((t) => [...document.querySelectorAll('.lic-tabs button')].find((b) => b.textContent.trim() === t).click(), multi.tabs[1]);
    await until(async () => (await page.$eval('.lic-body', (e) => e.textContent.slice(0, 400))) !== one, 'the other licence file to show');
    assert((await page.$eval('.lic-body', (e) => e.textContent.slice(0, 400))) !== one, `${multi.name}: its ${multi.tabs[1]} reads the same as its ${multi.tabs[0]}`);
    eq(await page.$eval('.lic-view-name', (e) => e.textContent.trim()), multi.name, 'switching file switched component too');
  });
  await journey('settings: a connection with a wrong key is refused next to the key field, the right key saves it, and it can be removed again', async () => {
    const url = sql("select url from services where kind = 'sonarr' order by id limit 1");
    assert(/^http/.test(url), `no Sonarr to borrow an address from: ${url}`);
    const addForm = async () => {
      await page.evaluate(() => [...document.querySelectorAll('#connections button')].find((b) => /Add a connection/.test(b.textContent)).click());
      await page.waitForSelector('#conn-secret', { timeout: 8000 });
    };
    const fill = (key) => page.evaluate((u, k) => {
      const kind = document.querySelector('#conn-kind');
      kind.value = 'sonarr'; kind.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#conn-name').value = 'QA second Sonarr';
      document.querySelector('#conn-url').value = u;
      document.querySelector('#conn-secret').value = k;
    }, url, key);
    const submit = () => page.evaluate(() => [...document.querySelectorAll('#connections button')].find((b) => /Test and save/.test(b.textContent)).click());

    await visit(s, '/settings/connections'); await page.waitForSelector('#connections .conn-row, #connections button');
    const before = Number(sql('select count(*) from services'));
    await addForm(); await fill('definitely-not-the-key'); await submit();
    // Refused, and said so beside the field that is wrong rather than somewhere general. The wait
    // is for the answer from the pretend Sonarr, however long that takes.
    const msg = await until(() => page.$eval('#conn-secret-err', (e) => e.textContent.trim()).catch(() => false), 'the key to be refused by the key field');
    eq(await page.$eval('#conn-secret', (e) => e.getAttribute('aria-invalid')), 'true', 'the key field is not marked wrong');
    assert(/key/i.test(msg), `no explanation by the key field: ${msg}`);
    eq(Number(sql('select count(*) from services')), before, 'a connection that failed its test was saved anyway');

    // The right key saves it.
    await fill('qa-sonarr-key'); await submit();
    // The database is the thing to wait for: the form is only done when the row is there.
    await until(() => Number(sql('select count(*) from services')) === before + 1, 'the right key to save the connection');
    const id = sql("select id from services where name = 'QA second Sonarr'");
    assert(id, 'the saved connection is not under the name it was given');

    // And it can be removed again: "Remove…" asks first, "Remove" does it.
    await visit(s, '/settings/connections'); await page.waitForSelector('#connections');
    await page.evaluate((name) => {
      const row = [...document.querySelectorAll('#connections .conn-row, #connections li, #connections tr')].find((r) => r.textContent.includes(name));
      [...row.querySelectorAll('button')].find((b) => /Remove/.test(b.textContent)).click();
    }, 'QA second Sonarr');
    // "Remove…" asks first, so wait for the plain "Remove" to appear rather than for a moment.
    await until(() => page.evaluate(() => !![...document.querySelectorAll('#connections button')].find((b) => b.textContent.trim() === 'Remove')), 'the confirmation to appear');
    // Which pages exist depends on what is connected: a removal asks again, as a save does (2.0.3: it did not,
    // and the Pipeline menu stayed as if the only Seerr were still there until a reload).
    const asked = []; const note = (r) => asked.push(r.method() + ' ' + new URL(r.url()).pathname); page.on('request', note);
    await page.evaluate(() => [...document.querySelectorAll('#connections button')].find((b) => b.textContent.trim() === 'Remove').click());
    await until(() => Number(sql('select count(*) from services')) === before, 'the connection to be removed');
    await until(() => asked.indexOf('GET /api/auth/me') > asked.findIndex((a) => a.startsWith('DELETE /api/services/')), 'the page to ask again what is connected').finally(() => page.off('request', note));
  });
  await journey('settings: a sentence a card reports back never pushes the page sideways on a phone', async () => {
    // What a card reports is a whole sentence, sometimes an address or a message from another
    // server, and at 390 px an unbroken one takes the page with it.
    const phone = await open(process.env.ADMIN_TOKEN, 390, 800);
    try {
      const url = sql("select url from services where kind = 'sonarr' order by id limit 1");
      await visit(phone, '/settings/connections');
      await phone.page.waitForSelector('#connections');
      await phone.page.evaluate(() => [...document.querySelectorAll('#connections button')].find((b) => /Add a connection/.test(b.textContent)).click());
      await phone.page.waitForSelector('#conn-secret', { timeout: 8000 });
      await phone.page.evaluate((u) => {
        const kind = document.querySelector('#conn-kind');
        kind.value = 'sonarr'; kind.dispatchEvent(new Event('change', { bubbles: true }));
        document.querySelector('#conn-url').value = u;
        document.querySelector('#conn-secret').value = 'definitely-not-the-key';
      }, url);
      await phone.page.evaluate(() => [...document.querySelectorAll('#connections button')].find((b) => /Test and save/.test(b.textContent)).click());
      const said = await until(() => phone.page.$eval('#conn-secret-err', (e) => e.textContent.trim()).catch(() => false), 'the card to report back');
      assert(said.length > 8, `the card reported nothing to test the layout with: "${said}"`);
      const box = await phone.page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
      assert(box.scroll <= box.inner + 1, `the page scrolls sideways (${box.scroll} > ${box.inner}) once a card reports back`);
      const found = await audit(phone.page);
      assert(!found.length, found.join('\n'));
    } finally { await phone.close(); }
  });
  await journey('settings: being told what is playing is not a switch any more', async () => {
    // 1.5.2 removed it: the socket is how the collector works, so there is nothing to turn on and
    // nothing that can be left off by somebody who never found the setting.
    await visit(s, '/settings/collection'); await page.waitForSelector('.fui-setting-row');
    assert(!(await page.$('#live_socket-label')), 'the live-updates switch is still on the settings page');
    const text = await page.$eval('main', (e) => e.innerText);
    assert(!/push what is playing/i.test(text), 'the settings page still offers to let Jellyfin push what is playing');
    assert(/While someone is watching, check every/.test(text), 'the collection intervals are gone from the page');
  });
  await journey('settings → Tasks: a section of its own, a row per job with its last run and a Run button, and each row opens its schedule', async () => {
    await visit(s, '/settings/tasks'); await page.waitForSelector('.task-row');
    assert(await page.$('.fui-sections__nav a[href="/settings/tasks"]'), 'Tasks is not a section of its own');
    const rows = await page.$$eval('.task-row', (els) => els.map((e) => [e.querySelector('.task-name')?.textContent || '', e.querySelector('a.task-link')?.getAttribute('href') || '', e.querySelector('.task-when')?.textContent || '']));
    assert(rows.length >= 8, `${rows.length} rows`);
    for (const id of ['sync_libraries', 'sync_changes', 'backup']) assert(rows.some(([, href]) => href === `/settings/tasks/${id}`), `${id} does not open its schedule`);
    assert(rows.every(([, , when]) => /Last ran .+ ago|Hasn’t run yet|Running|Failed/.test(when)), `a row without its last run: ${rows.map((r) => r[2]).join(' | ')}`);
    assert(await page.$('.task-row button.task-run[aria-label^="Run "]'), 'no Run button');
    await page.click('a.task-link[href="/settings/tasks/sync_libraries"]');
    await page.waitForSelector('#task-triggers .trigger-row');
    const said = await page.$$eval('#task-triggers .trigger-row .trigger-what', (els) => els.map((e) => e.textContent));
    eq(said, ['After Jellyfin’s library scan', 'Every 7 days'], 'what the old settings said');
  });
  await journey('settings → Tasks: Esc steps back from a schedule to the list, and the Run button lights up on its own', async () => {
    await visit(s, '/settings/tasks'); await page.waitForSelector('.task-row');
    // Centred first: scrolled only just into view, the lowest row sits under the status bar and a click lands there.
    await page.$eval('a.task-link[href="/settings/tasks/backup"]', (e) => e.scrollIntoView({ block: 'center' }));
    await page.click('a.task-link[href="/settings/tasks/backup"]'); await page.waitForSelector('#task-triggers');
    await page.keyboard.press('Escape');
    await until(() => page.evaluate(() => location.pathname === '/settings/tasks'), 'the list after Esc');
    await visit(s, '/settings/tasks/backup'); await page.waitForSelector('#task-triggers');
    await page.keyboard.press('Escape');
    await until(() => page.evaluate(() => location.pathname === '/settings/tasks'), 'the list after Esc, from a schedule opened by its address');
    await page.waitForSelector('.task-row .task-run');
    const row = '.task-row:has(.task-run)';
    await page.$eval(row, (e) => e.scrollIntoView({ block: 'center' }));
    const bg = (sel) => page.$eval(sel, (e) => getComputedStyle(e).backgroundColor);
    const [buttonRest, rowRest] = [await bg(`${row} .task-run`), await bg(row)];
    await page.hover(`${row} .task-run`); await wait(300);
    assert(await bg(`${row} .task-run`) !== buttonRest, 'the Run button does not answer the pointer');
    eq(await bg(row), rowRest, 'the row lights up as if the pointer were on the job, not on its Run button');
    await page.hover(`${row} .task-name`); await wait(300);
    assert(await bg(row) !== rowRest, 'the row no longer answers the pointer');
  });
  await journey('settings → Tasks: a trigger is added in the dialog, shown in words, kept by the server, and removed again', async () => {
    try {
      await call('/api/tasks/backup/triggers', { method: 'DELETE' });
      await visit(s, '/settings/tasks/backup'); await page.waitForSelector('#task-triggers');
      const addButton = async () => page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /Add trigger/.test(b.textContent)).click());
      await addButton(); await page.waitForSelector('.fui-modal #trigger-type');
      const types = await page.$$eval('#trigger-type option', (o) => o.map((x) => x.textContent));
      eq(types, ['Daily', 'Weekly', 'On an interval', 'On application startup'], 'a backup has nothing to do with Jellyfin’s scan');
      assert(!(await page.$('.fui-modal #trigger-limit')), 'a backup cannot be stopped half way, so it is offered no time limit');
      await page.select('#trigger-type', 'weekly'); await page.select('#trigger-day', '0'); await page.select('#trigger-time', '180');
      await page.evaluate(() => [...document.querySelectorAll('.fui-modal button')].find((b) => b.textContent.trim() === 'Add').click());
      const text = await until(() => page.$$eval('#task-triggers .trigger-what', (r) => r.map((x) => x.textContent).join(' | ')).then((t) => /Sunday/.test(t) && t), 'the new trigger in the list');
      assert(/Every Sunday at 3:00/.test(text), text);
      const kept = (await call('/api/tasks')).json.tasks.find((t) => t.id === 'backup').triggers;
      assert(kept.some((t) => t.type === 'weekly' && t.day === 0 && t.at_min === 180), JSON.stringify(kept));
      const before = kept.length;
      await page.click('#task-triggers .trigger-row:last-child button.trigger-remove');
      await until(async () => (await call('/api/tasks')).json.tasks.find((t) => t.id === 'backup').triggers.length === before - 1, 'the trigger removed on the server');
      // A job that reads the library also takes a limit and can follow the scan.
      await visit(s, '/settings/tasks/sync_changes'); await page.waitForSelector('#task-triggers');
      await addButton(); await page.waitForSelector('.fui-modal #trigger-type');
      const libTypes = await page.$$eval('#trigger-type option', (o) => o.map((x) => x.textContent));
      assert(libTypes.includes('After Jellyfin’s library scan'), libTypes.join(', '));
      assert(await page.$('.fui-modal #trigger-limit'), 'no time limit offered');
      await page.keyboard.press('Escape');
    } finally { await call('/api/tasks/backup/triggers', { method: 'DELETE' }); }
  });
  await journey('settings: a job is scheduled in one place; no schedule is left in Collection, Backups, Security or System', async () => {
    await visit(s, '/settings/collection'); await page.waitForSelector('.fui-setting-row');
    assert(!(await page.$('#follow_jellyfin_scan-label')) && !(await page.$('#sync_interval_h-label')), 'the library read is still scheduled under Collection');
    await visit(s, '/settings/backups'); await page.waitForSelector('#backup_keep-label');
    assert(!(await page.$('#backup_every_d-label')), 'backups are still scheduled under Backups');
    assert(await page.$('#backups a[href="/settings/tasks/backup"]'), 'Backups does not say where its schedule is');
    await visit(s, '/settings/security'); await page.waitForSelector('#geoip-database');
    assert(!(await page.$('#geoip_download-label')), 'the GeoIP download is still a switch under Security');
    await visit(s, '/settings/system'); await page.waitForSelector('#database');
    assert(!(await page.$('#tasks')), 'the old Tasks card is still under System');
  });
  await journey('settings: one section on screen at a time; /settings lands on Jellyfin, a sticky list reaches every section, and a section of settings needs no scrolling on a desktop', async () => {
    // The page was fourteen cards in one column and six hundred words of help: everything scrolled
    // past to reach anything. Now a section is one short screen and the list is how you move.
    await visit(s, '/settings');
    assert(/\/settings\/jellyfin$/.test(page.url()), `/settings landed on ${page.url()}`);
    const links = await page.$$eval('.fui-sections__nav a', (as) => as.map((a) => [a.getAttribute('href'), a.getAttribute('aria-current')]));
    for (const key of ['jellyfin', 'access', 'collection', 'network', 'security', 'connections', 'notifications', 'backups', 'import', 'system']) assert(links.some(([href]) => href === `/settings/${key}`), `the list has no ${key}`);
    eq(links.find(([href]) => href === '/settings/jellyfin')[1], 'page', 'the open section is not marked in the list');
    for (const key of ['jellyfin', 'collection', 'network', 'security']) {
      await visit(s, `/settings/${key}`); await page.waitForSelector('.fui-sections__body .fui-card');
      const fit = await page.evaluate(() => ({ h: document.documentElement.scrollHeight, w: window.innerHeight }));
      assert(fit.h <= fit.w, `/settings/${key} still scrolls on a 1440×900 desktop (${fit.h} > ${fit.w})`);
      const text = await page.$eval('.fui-sections__body', (e) => e.innerText);
      assert(!/Import from Jellystat|Outbound connections|Third-party licences/.test(text), `/settings/${key} shows another section's content`);
    }
  });
  await journey('server: one section on screen at a time; /server lands on Overview, the list reaches Jobs, Devices and Plugins, and #jobs still lands', async () => {
    // The same shape as Settings: the jobs list was the long card in the middle of one column.
    await visit(s, '/server');
    assert(/\/server\/overview$/.test(page.url()), `/server landed on ${page.url()}`);
    const links = await page.$$eval('.fui-sections__nav a', (as) => as.map((a) => [a.getAttribute('href'), a.getAttribute('aria-current')]));
    for (const key of ['overview', 'jobs', 'devices', 'plugins']) assert(links.some(([href]) => href === `/server/${key}`), `the list has no ${key}`);
    eq(links.find(([href]) => href === '/server/overview')[1], 'page', 'the open section is not marked in the list');
    let text = await page.$eval('.fui-sections__body', (e) => e.innerText);
    assert(/System/.test(text) && !/last user/i.test(text) && !/\bRuns\b/i.test(text), 'the overview shows another section’s content');
    await visit(s, '/server/jobs'); await page.waitForSelector('#jobs .jobs-table, #jobs .job-list', { timeout: 8000 });
    text = await page.$eval('.fui-sections__body', (e) => e.innerText);
    assert(/Scan Media Library/.test(text) && !/last user/i.test(text), 'the jobs section is not the jobs alone');
    await visit(s, '/server/devices'); await page.waitForSelector('.fui-sections__body table');
    assert(/last user/i.test(await page.$eval('.fui-sections__body', (e) => e.innerText)), 'the devices section has no devices');
    await visit(s, '/server#jobs');
    assert(/\/server\/jobs$/.test(page.url()), `#jobs landed on ${page.url()}`);
  });
  await journey('server: the log is a section of the server, not a page of its own; /events forwards with its filters', async () => {
    await visit(s, '/server/log'); await page.waitForSelector('.fui-sections__body table.events, .fui-sections__body .fui-empty', { timeout: 8000 });
    const links = await page.$$eval('.fui-sections__nav a', (as) => as.map((a) => a.getAttribute('href')));
    assert(links.includes('/server/log'), 'the list has no log');
    const menu = await page.$$eval('.fui-desktop-nav a.fui-desktop-nav__link', (as) => as.map((a) => a.textContent.trim()));
    assert(!menu.includes('Server log'), 'the log is still a page in the menu');
    await visit(s, '/events?type=AuthenticationFailed');
    assert(/\/server\/log\?type=AuthenticationFailed$/.test(page.url()), `/events landed on ${page.url()}`);
    await page.waitForSelector('.fui-sections__body .fui-chip--removable', { timeout: 8000 });
    assert(/Type: AuthenticationFailed/.test(await page.$eval('.fui-sections__body', (e) => e.innerText)), 'the type filter did not survive the forward');
  });
  await journey('server → Library health: a tile per kind, the list of the kind picked, set aside with a note, behind a toggle, and brought back', async () => {
    await visit(s, '/server/health'); await page.waitForSelector('.health-tiles .fui-stat-tile', { timeout: 8000 });
    const links = await page.$$eval('.fui-sections__nav a', (as) => as.map((a) => a.getAttribute('href')));
    assert(links.includes('/server/health'), 'Library health is not in the Server list');
    eq((await page.$$('.health-tiles .fui-stat-tile')).length, 8, 'one tile per kind');
    const label = await page.$eval('.fui-sections__nav a[href="/server/health"]', (a) => a.textContent.trim());
    eq(label, 'Library health');
    await page.evaluate(() => [...document.querySelectorAll('.health-tiles .fui-stat-tile')].find((t) => /Never identified/.test(t.innerText)).click());
    await until(() => /[?&]kind=unidentified/.test(page.url()), 'the tile to pick its kind');
    await page.waitForSelector('table.health tbody tr', { timeout: 8000 });
    const before = await page.$$eval('table.health tbody tr', (trs) => trs.length);
    const row = await page.$eval('table.health tbody tr', (tr) => ({ text: tr.innerText, href: tr.querySelector('a[href^="/items/"]')?.getAttribute('href') }));
    assert(row.href, 'the title does not lead to its page');
    assert(/no catalogue|never identified|matched/i.test(row.text), `the row does not say what is wrong: ${row.text}`);
    const title = await page.$eval('table.health tbody tr a[href^="/items/"]', (a) => a.textContent.trim());
    const listed = () => page.$$eval('table.health tbody tr a[href^="/items/"]', (as) => as.map((a) => a.getAttribute('href'))).catch(() => []);
    await page.evaluate(() => [...document.querySelector('table.health tbody tr').querySelectorAll('button')].find((b) => /Dismiss/.test(b.textContent)).click());
    await page.waitForSelector('.fui-modal input', { timeout: 5000 });
    await page.type('.fui-modal input', 'home video, on purpose');
    await page.evaluate(() => document.querySelector('.fui-modal form button[type=submit]').click());
    // A page holds 25; the next one moves up, so it is the title that goes, not a row.
    await until(async () => !(await listed()).includes(row.href), 'the row to be set aside');
    assert(before >= 1, 'nothing was listed');
    await page.evaluate(() => [...document.querySelectorAll('.fui-sections__body button, .fui-sections__body a')].find((b) => /Set aside/.test(b.textContent)).click());
    await until(() => /[?&]dismissed=1/.test(page.url()), 'the toggle to show what was set aside');
    const aside = await until(() => page.$$eval('table.health tbody tr', (trs) => trs.map((t) => t.innerText)).then((r) => r.find((t) => t.includes('home video, on purpose'))), 'the note beside what was set aside');
    assert(aside.includes(title), `set aside: ${aside}`);
    await page.evaluate(() => [...document.querySelectorAll('table.health tbody tr')].find((t) => t.innerText.includes('home video, on purpose')).querySelector('button').click());
    await until(async () => !(await page.$$eval('table.health tbody tr', (trs) => trs.map((t) => t.innerText).join('|'))).includes('home video, on purpose'), 'it to come back');
    assert(!s.problems.length, s.problems.join('\n'));
  });
  await journey('FinUI lives in its own repository: /finui is no page of finstats, and Settings → System leads to FinUI’s site', async () => {
    for (const route of ['/finui', '/finui/create', '/finui/button']) {
      await visit(s, route);
      assert(/Page not found/.test(await page.$eval('main', (e) => e.innerText)), `${route} is still a page`);
    }
    await visit(s, '/settings/system');
    const link = await until(() => page.$('#components a[href="https://finui.finstats.no/"]'), 'a link to FinUI’s site');
    eq(await link.evaluate((a) => a.rel), 'noopener noreferrer', 'the link carries nothing of finstats away');
  });
  await journey('Settings → Appearance: a FinUI preset changes how finstats looks to you, at once and for good, nobody else’s, and Reset takes it back', async () => {
    const accent = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
    const blue = 'light-dark(#1d4ed8, #3b82f6)';
    const enter = async (text) => {
      await page.$eval('#f-finui_preset', (i) => { i.value = ''; });
      await page.type('#f-finui_preset', text);
      await page.evaluate(() => [...document.querySelectorAll('#appearance button')].find((b) => b.textContent.trim() === 'Save').click());
    };
    eq((await call('/api/me/appearance', { method: 'PUT', body: { finui_preset: '' } })).status, 200, 'none to start from');
    try {
      await visit(s, '/settings/appearance');
      const before = await accent();
      await until(() => page.$('#f-finui_preset'), 'the preset field');
      await enter('curl -fsSL https://finui.finstats.no/install.sh | sh -s -- 0201');   // a pasted install line has the code in it
      await until(async () => (await accent()) === blue, 'the blue accent on this page, without a reload');
      await until(async () => (await page.$eval('#f-finui_preset', (i) => i.value)) === '0201', 'the field keeping the code alone');
      const said = await page.$eval('#appearance', (c) => c.innerText);
      assert(/Accent\s+Blue/.test(said), `what the preset means: ${said.replace(/\s+/g, ' ')}`);
      assert(await page.$('#appearance a[href="https://finui.finstats.no/create/?preset=0201"]'), 'a way to change it in FinUI create');
      await visit(s, '/');
      eq(await accent(), blue, 'every page wears it after a reload');
      // A font is part of a look: text in Lora, its file served by finstats and loaded.
      const presets = await (await fetch(process.env.BASE + '/assets/finui/create/presets.json')).json();
      const lora = presets.axes.map((a) => (a.key === 'font' ? a.options.findIndex((o) => o.key === 'lora') : 0).toString(36)).join('');
      eq((await call('/api/me/appearance', { method: 'PUT', body: { finui_preset: lora } })).status, 200);
      await visit(s, '/');
      await until(() => page.evaluate(async () => { await document.fonts.ready; return getComputedStyle(document.body).fontFamily.startsWith('"Lora Variable"') && document.fonts.check('16px "Lora Variable"'); }), 'the text in Lora, loaded');
      eq((await call('/api/me/appearance', { method: 'PUT', body: { finui_preset: '0201' } })).status, 200);
      // A code that names nothing is refused in words, and changes nothing.
      await visit(s, '/settings/appearance');
      await until(() => page.$('#f-finui_preset'), 'the preset field');
      await enter('zz');
      await until(() => page.$('#appearance .fui-field__error'), 'an error for a code that names nothing');
      s.problems.splice(0, s.problems.length, ...s.problems.filter((p) => p !== '400 /api/me/appearance' && !/Failed to load resource.*\b400\b/.test(p)));   // that refusal is the point
      eq(await accent(), blue, 'a refused code changes nothing');
      eq((await (await call('/api/me/appearance')).json).finui_preset, '0201', 'a refused code saved nothing');
      eq((await (await call('/api/me/appearance', { as: 'user' })).json).finui_preset, '', 'and nobody else has it');
      await page.evaluate(() => [...document.querySelectorAll('#appearance button')].find((b) => b.textContent.trim() === 'Reset').click());
      await until(async () => (await accent()) === before, 'FinUI as it ships again');
      eq((await (await call('/api/me/appearance')).json).finui_preset, '', 'Reset saved none');
      assert(!s.problems.length, s.problems.join('\n'));
    } finally {
      await call('/api/me/appearance', { method: 'PUT', body: { finui_preset: '' } });
    }
    // Somebody with no permission at all has a look of their own to choose.
    const u = await open(process.env.USER_TOKEN, 1440, 900);
    try {
      await visit(u, '/settings/appearance');
      assert(await until(() => u.page.$('#f-finui_preset'), 'the preset field for somebody without permissions'), 'no Appearance for somebody without permissions');
    } finally { await u.close(); }
  });
  await journey('Settings → Appearance: what the field for a look says fits in it, in every language', async () => {
    const p = await open(process.env.ADMIN_TOKEN, 390, 800);
    try {
      await visit(p, '/settings/appearance');
      await until(() => p.page.$('#f-finui_preset'), 'the field');
      for (const f of fs.readdirSync(path.join(ROOT, 'web/assets/i18n')).filter((x) => x.endsWith('.json'))) {
        const said = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/assets/i18n', f), 'utf8')).settings.appearance.preset_placeholder;
        const [needs, has] = await p.page.$eval('#f-finui_preset', (i, text) => { const c = getComputedStyle(i), m = document.createElement('canvas').getContext('2d'); m.font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`; return [m.measureText(text).width, i.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight)]; }, said);
        assert(needs <= has, `${f}: “${said}” needs ${Math.round(needs)} px of ${Math.round(has)}`);
      }
    } finally { await p.close(); }
  });
  await journey('Settings → Appearance offers no styles of its own, only a FinUI preset, and finstats’ own menu wears the menu a preset picks', async () => {
    // finstats ships one look; the styles are FinUI create's, which makes the code a person pastes here.
    const presets = await (await fetch(process.env.BASE + '/assets/finui/create/presets.json')).json();
    const codeOf = (key) => { const st = presets.styles.find((x) => x.key === key); return presets.axes.map((a) => Math.max(0, a.options.findIndex((o) => o.key === st.picks[a.key])).toString(36)).join(''); };
    eq((await call('/api/me/appearance', { method: 'PUT', body: { finui_preset: codeOf('noir') } })).status, 200, 'Noir’s code');
    try {
      await visit(s, '/settings/appearance');
      await until(async () => (await page.$eval('#f-finui_preset', (i) => i.value).catch(() => null)) === codeOf('noir'), 'the code shown');
      eq(await page.$('#f-finui_style'), null, 'a choice of styles in Appearance');
      assert(!/Washi|Arcade/.test(await page.$eval('#appearance', (e) => e.innerText)), 'Appearance still names FinUI create’s styles');
      // Noir draws the open item of a menu with an outline: finstats' menu too, not only FinUI's own lists.
      await until(() => page.evaluate(() => /inset/.test(getComputedStyle(document.querySelector('.fui-desktop-nav__link.is-current')).boxShadow)), 'the menu’s open item outlined');
      assert(!s.problems.length, s.problems.join('\n'));
    } finally {
      await call('/api/me/appearance', { method: 'PUT', body: { finui_preset: '' } });
    }
  });
  await journey('a library shows everything in it: from Recently added to a grid of every title, searched and sorted', async () => {
    const lib = sql("select library_id from items where type in ('Movie', 'Series') and removed = 0 group by 1 order by count(*) desc limit 1");
    const total = Number(sql(`select count(*) from items where library_id = '${lib}' and removed = 0 and type in ('Movie', 'Series', 'MusicAlbum', 'MusicVideo', 'Video', 'Book', 'AudioBook')`));
    await visit(s, `/libraries/${lib}?days=0`);
    const link = await until(() => page.$(`a[href="/libraries/${lib}/titles"]`), 'a way to everything in the library beside Recently added');
    await link.click();
    await until(() => new URL(page.url()).pathname === `/libraries/${lib}/titles`, 'the page of every title');
    await page.waitForSelector('.titles-grid .fui-media-card', { timeout: 8000 });
    const shown = await page.$$eval('.titles-grid .fui-media-card', (cs) => cs.length);
    eq(shown, Math.min(total, 60), 'the first sixty, or all of them');
    assert(new RegExp(`${total} titles?`).test(await page.$eval('main', (e) => e.innerText)), 'it says how many there are');
    const first = await page.$eval('.titles-grid .fui-media-card .fui-media-card__name', (e) => e.textContent);
    await page.type('.titles-search input', first.split(' ')[0]);
    await until(async () => (await page.$$eval('.titles-grid .fui-media-card', (cs) => cs.length)) < shown || shown === 1, 'the search to narrow the grid');
    assert(/[?&]q=/.test(page.url()), 'the search is in the address');
    await page.evaluate(() => { const i = document.querySelector('.titles-search input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.evaluate(() => [...document.querySelectorAll('.titles-sort [role=radio]')].find((b) => /Added/.test(b.textContent)).click());
    await until(() => /sort=added/.test(page.url()), 'the sort in the address');
    const newest = sql(`select name from items where library_id = '${lib}' and removed = 0 and type in ('Movie', 'Series', 'MusicAlbum', 'MusicVideo', 'Video', 'Book', 'AudioBook') order by date_created desc, name collate nocase limit 1`);
    await until(async () => (await page.$eval('.titles-grid .fui-media-card .fui-media-card__name', (e) => e.textContent)) === newest, `${newest} first when newest first`);
    assert(!s.problems.length, s.problems.join('\n'));
    // A library bigger than a page: the next sixty arrive as the end of the grid comes into view.
    const w = (q) => execFileSync('sqlite3', [process.env.QA_DB, q]);
    w(`INSERT INTO items(id, library_id, type, name, production_year, removed, updated_at) VALUES ${Array.from({ length: 100 }, (_, n) => `('${madeUp(`qa-browse-${n}`)}', '${lib}', 'Movie', 'Zz Invented Film ${String(n).padStart(3, '0')}', 2001, 0, 0)`).join(', ')}`);
    try {
      await visit(s, `/libraries/${lib}/titles`); await page.waitForSelector('.titles-grid .fui-media-card');
      eq(await page.$$eval('.titles-grid .fui-media-card', (cs) => cs.length), 60);
      await page.evaluate(() => document.querySelector('.titles-tail').scrollIntoView());
      await until(async () => (await page.$$eval('.titles-grid .fui-media-card', (cs) => cs.length)) === Math.min(120, total + 100), 'the next sixty as the end comes into view');
      await page.evaluate(() => document.querySelector('.titles-tail').scrollIntoView());
      await until(async () => (await page.$$eval('.titles-grid .fui-media-card', (cs) => cs.length)) === total + 100, 'all of them in the end');
      assert(await page.$eval('.titles-more', (b) => b.hidden), 'Show more is offered when there is nothing more');
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { w(`DELETE FROM items WHERE id LIKE '${madeUp('qa-browse-')}%'`); }
  });
  await journey('a ranked row with nothing under its name centres the name on the row, like its picture', async () => {
    // 2.2.0: such a row kept an empty second line, so the name sat at the top beside a centred avatar.
    for (const route of ['/']) {
      await visit(s, route); await page.waitForSelector('.fui-rank-list__row', { timeout: 8000 });
      const off = await page.$$eval('.fui-rank-list__row', (rows) => rows.filter((r) => r.getClientRects().length).map((r) => {
        const sub = r.querySelector('.fui-rank-list__sub');
        if (sub && sub.textContent.trim()) return null;
        // Against its picture (or its number, without one): the first and last rows are padded on one side only.
        const a = (r.querySelector('.fui-avatar, .fui-poster') || r.querySelector('.fui-rank-list__rank')).getBoundingClientRect(), n = r.querySelector('.fui-rank-list__name').getBoundingClientRect();
        return Math.abs((n.top + n.bottom) / 2 - (a.top + a.bottom) / 2);
      }).filter((d) => d != null));
      assert(off.length, `${route}: no row without a line under its name to look at`);
      assert(off.every((d) => d <= 2), `${route}: names off centre by ${off.map((d) => d.toFixed(1)).join(', ')} px`);
    }
  });
  await journey('nothing in a stat tile reaches past its edge: a long value and its sparkline share the row at every width', async () => {
    // 2.2.0: a wide value ("56d 23h") pushed the dashboard's sparkline out of its tile, its last point cut off.
    const lib = sql('select id from libraries order by name limit 1');
    const bad = [];
    for (const w of [1440, 1300, 1169, 1000, 900, 760, 600, 390]) {
      await page.setViewport({ width: w, height: 900 });
      for (const route of ['/', `/users/${ADMIN}?days=0`, `/libraries/${lib}?days=0`]) {
        await visit(s, route); await page.waitForSelector('.fui-stat-tile', { timeout: 8000 }).catch(() => {});
        bad.push(...(await page.$$eval('.fui-stat-tile', (tiles, w, route) => tiles.filter((t) => t.getClientRects().length).flatMap((t) => {
          const box = t.getBoundingClientRect(), right = box.right - parseFloat(getComputedStyle(t).paddingRight) + 1;
          return [...t.querySelectorAll('*')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().right > right)
            .slice(0, 1).map((e) => `${route} at ${w} px: “${t.querySelector('.fui-stat-tile__label')?.textContent}”: <${e.tagName.toLowerCase()} class="${e.getAttribute('class') || ''}"> ends ${Math.round(e.getBoundingClientRect().right - right)} px past the edge`);
        }), w, route)));
      }
    }
    await page.setViewport({ width: 1440, height: 900 });
    assert(!bad.length, bad.slice(0, 10).join('\n'));
  });
  await journey('a grid of three, four, six or eight tiles fills its rows at every width: no tile left alone under the others', async () => {
    // 2.2.0: at 1169 px the dashboard's four tiles fit three to a row, and the fourth sat alone under them.
    const lib = sql('select id from libraries order by name limit 1');
    const bad = [];
    for (const w of [1440, 1169, 1000, 900, 760, 600, 390]) {
      await page.setViewport({ width: w, height: 900 });
      for (const route of ['/', `/users/${ADMIN}?days=0`, `/libraries/${lib}?days=0`, '/server/health', '/together?days=30', '/pipeline?days=30']) {
        await visit(s, route); await page.waitForSelector('.fui-stat-tile__grid', { timeout: 8000 }).catch(() => {});
        bad.push(...(await page.$$eval('.fui-stat-tile__grid', (grids, w, route) => grids.filter((g) => g.getClientRects().length).map((g) => {
          const tiles = [...g.children].filter((t) => t.getClientRects().length), n = tiles.length;
          if (![3, 4, 6, 8].includes(n)) return null;
          const across = tiles.filter((t) => Math.abs(t.offsetTop - tiles[0].offsetTop) < 2).length;
          return n % across ? `${route} at ${w} px: ${n} tiles, ${across} to a row` : null;
        }).filter(Boolean), w, route)));
      }
    }
    await page.setViewport({ width: 1440, height: 900 });
    assert(!bad.length, bad.join('\n'));
  });
  await journey('server → Library health draws every kind of finding: a hole in a season, a thin season, seasons that differ', async () => {
    // 2.2.0 first deployed: a gap's and a thin season's evidence carry `files` as a count, and the list mapped it as a list.
    const w = (q) => execFileSync('sqlite3', [process.env.QA_DB, q], { encoding: 'utf8' });
    const [ser, season] = sql("select series_id, parent_index_number from items where type = 'Episode' and parent_index_number > 0 and size_bytes is not null group by 1, 2 having count(*) >= 4 and min(index_number) = 1 order by 1, 2 limit 1").split('|');
    w(`DROP TABLE IF EXISTS qa_keep_kinds; CREATE TABLE qa_keep_kinds AS SELECT id, path, size_bytes, bitrate, width, height, video_codec, runtime_s FROM items WHERE series_id = '${ser}';
       UPDATE items SET path = NULL, size_bytes = NULL WHERE series_id = '${ser}' AND parent_index_number = ${season} AND index_number = 2;
       UPDATE items SET bitrate = 300000, runtime_s = 1500, width = 1920, height = 1080, video_codec = 'hevc' WHERE series_id = '${ser}' AND parent_index_number = ${season} AND index_number <> 2;
       UPDATE items SET width = 1280, height = 720 WHERE series_id = '${ser}' AND parent_index_number <> ${season};`);
    try {
      eq((await call('/api/tasks/sync_changes/run', { method: 'POST' })).status, 202);
      eq((await waitForTask('sync_changes')).state, 'ok');
      for (const kind of ['gap', 'thin', 'season_drift', '']) {
        await visit(s, `/server/health${kind ? '?kind=' + kind : ''}`);
        await until(() => page.$('table.health tbody tr, .fui-sections__body .fui-empty, .fui-sections__body .fui-error'), `the ${kind || 'whole'} list`);
        assert(!s.problems.length, `${kind || 'every kind'}: ${s.problems.join('\n')}`);
        assert(!(await page.$('.fui-sections__body .error, .fui-sections__body [role=alert]')), `${kind || 'every kind'}: the page could not load`);
        if (kind) assert((await page.$$('table.health tbody tr')).length, `no ${kind} listed`);
      }
    } finally {
      w(`UPDATE items SET path = k.path, size_bytes = k.size_bytes, bitrate = k.bitrate, width = k.width, height = k.height, video_codec = k.video_codec, runtime_s = k.runtime_s
           FROM qa_keep_kinds k WHERE k.id = items.id; DROP TABLE qa_keep_kinds;`);
      await call('/api/tasks/sync_changes/run', { method: 'POST' }); await waitForTask('sync_changes');
    }
  });
  await journey('a library page says how many things there are to look at and leads to them; someone who may not see the server gets no card and asks nothing', async () => {
    const lib = sql('select library_id from health_libraries group by 1 order by count(*) desc limit 1');
    await visit(s, `/libraries/${lib}?days=0`);
    const link = await until(() => page.$('.health-card a[href^="/server/health?library_id="]'), 'the Library health card');
    const text = await page.$eval('.health-card', (e) => e.innerText);
    assert(/\d+ things? to look at/.test(text), `the card says: ${text}`);
    await link.click();
    await until(() => new URL(page.url()).pathname === '/server/health' && new URL(page.url()).searchParams.get('library_id') === lib, 'the card to open the section for that library');
    await page.waitForSelector('.health-tiles .fui-stat-tile');
    const u = await open(process.env.USER_TOKEN, 1440, 900);
    try {
      await visit(u, `/libraries/${lib}?days=0`);
      assert(!(await u.page.$('.health-card')), 'a viewer is shown the card');
      assert(!u.problems.length, u.problems.join('\n'));
    } finally { await u.close(); }
  });
  await journey('together: tiles, a chart, the pairs table names the seeded pair, and someone who may only see themselves sees only their own', async () => {
    await visit(s, '/together?days=30'); await page.waitForSelector('.fui-stat-tile', { timeout: 8000 });
    assert((await page.$$('.fui-stat-tile')).length >= 3, 'the page opens on tiles');
    const text = await page.$eval('main', (e) => e.innerText);
    assert(/Together over time/.test(text) && (await page.$('.fui-card svg')), 'no chart of time together against time alone');
    assert(/Who watches with whom/.test(text), 'no pairs table');
    const rows = await page.$$eval('table.pairs tbody tr', (trs) => trs.map((t) => t.innerText));
    assert(rows.some((r) => /alex/.test(r) && /maria/.test(r)), `alex and maria are not a pair: ${rows.join(' | ')}`);
    assert(/Recent evenings/.test(text), 'no recent evenings');
    await visit(s, `/users/${ADMIN}?days=30`);
    assert(await page.$('a[href^="/together?user_id="]'), 'the profile card does not lead to Together');
    const u = await open(process.env.USER_TOKEN, 1440, 900);
    try {
      await visit(u, '/together?days=30'); await u.page.waitForSelector('.fui-stat-tile', { timeout: 8000 });
      const menu = await u.page.$$eval('.fui-desktop-nav a.fui-desktop-nav__link', (as) => as.map((a) => a.textContent.trim()));
      assert(menu.includes('Together'), 'Together is not in the menu for a viewer');
      const own = await u.page.$$eval('table.pairs tbody tr', (trs) => trs.map((t) => t.innerText));
      eq(own.length, 1, `sam has one pair: ${own.join(' | ')}`);
      assert(/alex/.test(own[0]) && !/priya|leo|jonas|maria/.test(await u.page.$eval('main', (e) => e.innerText)), 'other people are named');
      assert(!u.problems.some((p) => p.startsWith('exception')), u.problems.join('\n'));
    } finally { await u.close(); }
  });
  await journey('settings → API keys: a calendar key from its template is shown once with its address, listed, and revoked', async () => {
    await visit(s, '/settings/keys');
    const said = await makeKey(page, { template: 'calendar', name: 'Browser test key' });
    assert(secretIn(said), 'the key is shown');
    assert(/calendar\.ics\?key=fs_/.test(said) && !/claude mcp/.test(said), 'the subscription address for a calendar key, and nothing about assistants, which it does not open');
    assert((await page.$$('#key-fresh .fui-copy__button')).length >= 3, 'a copy button for the key, the address and the command');
    await page.reload({ waitUntil: 'networkidle2' }); await page.waitForSelector('.key-item');
    assert(!(await page.$('#key-fresh')) && !(await page.evaluate(() => document.body.innerText)).includes(secretIn(said)), 'shown once');
    assert(/Calendar feed: Read/.test(await keyRow(page, 'Browser test key')), 'listed, with what it opens');
    // Its secret has stood in an address, so it stays what it is: said before anybody tries.
    await keyMenu(page, 'Browser test key', 'Edit'); await keyStep(page, '#key-form', 'the form');
    assert(/can never open more/.test(await page.$eval('#key-form', (e) => e.innerText)) && await page.$eval('#key-row-0', (e) => e.disabled) && !(await page.$('.key-part .key-row__remove')), 'a calendar key is said to stay one');
    await page.evaluate(() => document.querySelector('.back-link').click()); await until(() => page.$('.key-item'), 'the list');
    await keyMenu(page, 'Browser test key', 'Revoke…');
    await keyQuestion(page); await press(page, '.fui-modal button', 'Revoke');
    await until(() => page.$eval('#keys [role=status]', (e) => /“Browser test key” is revoked/.test(e.textContent)), 'what was done, said');
    assert(!(await keyRow(page, 'Browser test key')), 'the key is gone');
    await until(() => page.evaluate(() => document.activeElement.closest('#keys') !== null), 'the focus to be on what came of it, not at the top of the page');
  });
  await journey('settings → API keys: a key made from nothing opens what was chosen and no more; edited it opens more, rolled it has a new secret, revoked it opens nothing', async () => {
    await visit(s, '/settings/keys'); await toKeyForm(page, 'none');
    eq(await permissionRows(page), [['', undefined]], 'nothing is chosen for them');
    await page.type('#key-name', 'QA from nothing');
    await page.select('#key-row-0', 'activity');
    assert((await page.$eval('#key-row-0-said', (e) => e.innerText)).length > 10, 'under the row stands what it opens');
    eq([await page.$eval('#key-row-0-area', (e) => e.value), await page.$$eval('#key-row-0-level option', (os) => os.map((o) => o.textContent))], ['watching', ['Read', 'Edit']], 'the row says its area, and how far it may go');
    assert(!(await page.$('.key-glyph, .key-glance, .fui-steps')), 'no drawn key, no key beside the form and no steps: a form like Cloudflare’s');
    await keyForward(page);
    const summary = await page.$eval('.key-full', (e) => e.innerText);
    assert(/Activity: Read/.test(summary) && /Only your own data/.test(summary) && /From anywhere/.test(summary) && /until you revoke it/.test(summary), `the summary: ${summary}`);
    const before = (await ok('/api/keys')).keys.length;
    await keySave(page);
    const said = await freshKey(page), key = secretIn(said);
    eq((await ok('/api/keys')).keys.length, before + 1, 'made once, and only when asked');
    const here = new URL(BASE).origin;
    assert(said.includes(`curl -H "Authorization: Bearer ${key}" ${here}/api/keys/verify`), 'a command that tries it');
    assert(said.includes(`claude mcp add --transport http finstats ${here}/mcp --header "Authorization: Bearer ${key}"`) && /"mcpServers"/.test(said), 'the lines for an assistant');
    eq([await withKey(key, '/api/activity'), await withKey(key, '/api/libraries')], [200, 403], 'what it opens');
    // Edit: the same form, filled in; what changes is marked before it is saved.
    await keyMenu(page, 'QA from nothing', 'Edit'); await keyStep(page, '#key-form', 'the form, filled in');
    eq([await page.$eval('#key-name', (e) => e.value), await permissionRows(page)], ['QA from nothing', [['activity', 'Read']]]);
    await press(page, '.key-part button', 'Add another');
    eq(await page.evaluate(() => document.activeElement.id), 'key-row-1', 'the new row has the focus');
    assert(!(await page.$$eval('#key-row-1 option', (os) => os.map((o) => o.value))).includes('activity'), 'what is chosen is not offered twice');
    // An area chosen first leaves only what is in it.
    await page.select('#key-row-1-area', 'library');
    eq(await page.$$eval('#key-row-1 option', (os) => os.map((o) => o.value).filter(Boolean)), ['library', 'health'], 'the permissions of the area chosen');
    await page.select('#key-row-1', 'library');
    await keyForward(page);
    assert(/Library: Read\s*New/.test(await page.$eval('.key-full', (e) => e.innerText)), 'what is new is marked');
    await keySave(page); await until(() => page.$('.key-item'), 'the list');
    eq([await withKey(key, '/api/activity'), await withKey(key, '/api/libraries')], [200, 200], 'the same key opens more');
    // Roll: a new secret for the same key.
    await keyMenu(page, 'QA from nothing', 'Roll…');
    await keyQuestion(page);
    assert(/The old one stops at once/.test(await until(() => page.$eval('.fui-modal', (e) => e.innerText), 'the question')), 'what rolling does is said first');
    await press(page, '.fui-modal button', 'Roll the key');
    const rolled = secretIn(await freshKey(page));
    assert(rolled && rolled !== key, 'a new secret');
    eq([await withKey(key, '/api/activity'), await withKey(rolled, '/api/libraries')], [401, 200], 'the old one stops, the new one opens the same');
    await press(page, '#key-fresh button', 'I have copied it'); assert(!(await page.$('#key-fresh')), 'put away');
    await keyMenu(page, 'QA from nothing', 'Revoke…'); await keyQuestion(page); await press(page, '.fui-modal button', 'Revoke');
    await until(async () => !(await keyRow(page, 'QA from nothing')), 'the key to go');
    eq(await withKey(rolled, '/api/activity'), 401);
  });
  await journey('settings → API keys: what is about the whole server says it takes everybody’s data, and switches to it on the spot', async () => {
    await visit(s, '/settings/keys'); await toKeyForm(page, 'none'); await page.type('#key-name', 'QA whole server');
    await page.select('#key-row-0', 'backups');
    const said = () => page.$eval('#key-row-0-said', (e) => e.innerText);
    assert(/has to be for everybody’s data/.test(await said()), 'said at the row, before anything fails');
    await page.click('#key-form button[type=submit]');
    assert(await page.$('#key-form') && /Make it for everybody/.test(await page.evaluate(() => document.activeElement.textContent)), 'not sent on as it is: the way out has the focus');
    await page.keyboard.press('Enter');
    eq(await page.$eval('#key-whose', (e) => e.value), 'everyone', 'everybody’s is chosen');
    assert(!/has to be/.test(await said()), 'and nothing is left to say');
    await page.select('#key-whose', 'me');
    assert(/has to be for everybody’s data/.test(await said()), 'switched back, it says so again');
  });
  await journey('settings → API keys: an address the server refuses is said at that address, with everything as it was left; Back goes a step back', async () => {
    await visit(s, '/settings/keys'); await toKeyForm(page, 'dashboard'); await page.type('#key-name', 'QA addresses');
    for (const [i, a] of ['192.168.1.0/24', 'the kitchen'].entries()) { await press(page, '.key-part button', 'Add an address'); await page.type(`#key-address-${i}`, a); }
    eq(await page.$$eval('#key-address-1-op option', (os) => os.map((o) => o.textContent)), ['Is in', 'Is not in'], 'an operator for each address');
    await page.select('#key-address-1-op', 'deny');
    await press(page, '.fui-chip--choice', '90 days');
    const rows = await permissionRows(page);
    await keyForward(page);
    assert(/Only from 192\.168\.1\.0\/24, but not from the kitchen/.test(await page.$eval('.key-full', (e) => e.innerText)), 'where it may be used from, in words');
    await page.goBack(); await keyStep(page, '#key-form', 'the form again');
    eq([await page.$eval('#key-name', (e) => e.value), await permissionRows(page), await page.$eval('#key-address-0', (e) => e.value), await page.$eval('#key-ends', (e) => e.value !== '')], ['QA addresses', rows, '192.168.1.0/24', true], 'as it was left');
    await keyForward(page); await keySave(page);
    await until(() => page.$('#key-address-1-err'), 'the refusal at its address');
    assert(/the kitchen/.test(await page.$eval('#key-address-1-err', (e) => e.innerText)) && !(await page.$('#key-address-0-err')), 'at the one it is about');
    eq(await page.evaluate(() => document.activeElement.id), 'key-address-1', 'with the focus on it');
    await page.evaluate(() => document.querySelector('.back-link').click()); await until(() => page.$('.key-item, #keys .fui-empty'), 'the list');
    assert(!(await keyRow(page, 'QA addresses')), 'nothing was made');
    eq(s.problems.filter((p) => !/^400 \/api\/keys|status of 400/.test(p)), []); s.problems.length = 0;
  });
  await journey('settings → API keys: a key is made with the keyboard alone', async () => {
    await visit(s, '/settings/keys');
    const at = () => page.evaluate(() => { const e = document.activeElement; return `${e.id} ${e.className} ${e.getAttribute('aria-label') || ''} ${e.textContent.trim().slice(0, 40)}`; });
    const tabTo = async (what, max = 60) => { for (let i = 0; i < max; i++) { if (what.test(await at())) return; await page.keyboard.press('Tab'); } throw new Error(`Tab never reached ${what}; last at ${await at()}`); };
    await page.evaluate(() => document.querySelector('#keys .fui-card__title').closest('main').focus());
    await tabTo(/Make a key$/); await page.keyboard.press('Enter'); await keyStep(page, '.key-templates', 'what to start from');
    await tabTo(/^key-template-none-use /); await page.keyboard.press('Enter'); await keyStep(page, '#key-form', 'the form');
    await tabTo(/^key-name/); await page.keyboard.type('QA keyboard');
    await tabTo(/^key-row-0-area /); await page.keyboard.type('Yours');
    await tabTo(/^key-row-0 /); await page.keyboard.type('Watchl');
    await tabTo(/^key-row-0-level /); await page.keyboard.type('Edit');
    eq(await permissionRows(page), [['watchlist', 'Edit']]);
    await tabTo(/Add another/); await page.keyboard.press('Enter'); await page.keyboard.type('Reca');
    await tabTo(/Remove Recap/); await page.keyboard.press('Enter');
    eq([await permissionRows(page), await page.evaluate(() => document.activeElement.id)], [[['watchlist', 'Edit']], 'key-row-0'], 'a row taken away leaves the focus on the one that took its place');
    await tabTo(/Look it over/); await page.keyboard.press('Enter'); await keyStep(page, '.key-full', 'the summary');
    await tabTo(/Make the key/); await page.keyboard.press('Enter');
    assert(secretIn(await freshKey(page)), 'made');
    eq(await page.evaluate(() => document.activeElement.closest('#key-fresh') !== null), true, 'the focus is on the new key');
    for (const k of (await ok('/api/keys')).keys.filter((k) => k.name === 'QA keyboard')) await call(`/api/keys/${k.id}`, { method: 'DELETE' });
  });
  await journey('settings → API keys: somebody without permissions is offered only what they may give', async () => {
    const u = await open(process.env.USER_TOKEN, 1440, 900);
    try {
      await visit(u, '/settings/keys'); await u.page.evaluate(() => document.querySelector('#key-new a').click()); await keyStep(u.page, '.key-templates', 'what to start from');
      const starts = await u.page.$$eval('[data-template]', (es) => es.map((e) => e.dataset.template));
      assert(starts.includes('calendar') && !starts.includes('backup'), `templates: ${starts}`);
      await u.page.click('[data-template=none]'); await keyStep(u.page, '#key-form', 'the form');
      const offered = await u.page.$$eval('#key-row-0 option', (os) => os.map((o) => o.value).filter(Boolean));
      assert(offered.includes('activity') && offered.includes('watchlist') && !offered.some((g) => ['server', 'addresses', 'security', 'settings', 'backups', 'audit', 'access', 'downloads'].includes(g)), `offered: ${offered}`);
      await u.page.select('#key-row-0', 'activity');
      eq(await u.page.$$eval('#key-row-0-level option', (os) => os.map((o) => o.value)), ['read'], 'no Edit for somebody who may not manage');
      assert(!(await u.page.$('#key-whose')) && /which you do not have/.test(await u.page.$eval('#key-people', (e) => e.innerText)), 'everybody’s data is not offered, and why is said');
      eq(u.problems, []);
    } finally { await u.close(); }
  });
  await journey('settings → API keys: whoever somebody is, the form offers what they may give and nothing else, and they make a key with it', async () => {
    const was = (await ok('/api/permissions')).users.find((x) => x.id === process.env.USER_ID).permissions;
    const wrong = [];
    try {
      for (const set of [[], ['notify'], ['see_downloads', 'see_server'], ['see_everyone', 'see_network'], ['manage'], ['manage', 'see_everyone'], ['see_everyone', 'see_network', 'see_server', 'see_downloads', 'notify', 'manage']]) {
        const who = set.join('+') || 'sign in only';
        await ok(`/api/permissions/users/${process.env.USER_ID}`, { method: 'PUT', body: { permissions: ['sign_in', ...set] } });
        const u = await open(process.env.USER_TOKEN, 1440, 900);
        try {
          await visit(u, '/settings/keys'); await toKeyForm(u.page, 'none'); await u.page.type('#key-name', `QA ${who}`.slice(0, 60));
          const offered = [];
          const drawn = () => u.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const options = (sel) => u.page.$$eval(`${sel} option`, (os) => os.map((o) => o.value).filter(Boolean));
          // An area chosen leaves only what is in it, so each is gone through.
          for (const area of await options('#key-row-0-area')) {
            await u.page.select('#key-row-0-area', area); await drawn();
            for (const group of await options('#key-row-0')) {
              await u.page.select('#key-row-0', group); await drawn();
              offered.push(...(await options('#key-row-0-level')).map((l) => `${group}:${l}`));
            }
          }
          const may = mayGive(set);
          if (offered.sort().join() !== [...may].sort().join()) wrong.push(`${who}: offered beyond it ${offered.filter((x) => !may.includes(x))}; missing ${may.filter((x) => !offered.includes(x))}`);
          const everyone = await u.page.$eval('#key-whose', (e) => [...e.options].some((o) => o.value === 'everyone' && !o.disabled)).catch(() => false);
          if (everyone !== set.includes('see_everyone')) wrong.push(`${who}: everybody’s data is ${everyone ? '' : 'not '}offered`);
          await u.page.select('#key-row-0-area', 'watching'); await drawn(); await u.page.select('#key-row-0', 'activity'); await drawn(); await u.page.select('#key-row-0-level', 'read'); await drawn();
          await keyForward(u.page); await keySave(u.page);
          const key = secretIn(await freshKey(u.page));
          if (await withKey(key, '/api/activity') !== 200) wrong.push(`${who}: the key made does not open what was chosen`);
          if (await withKey(key, '/api/settings') !== 403) wrong.push(`${who}: the key made opens more`);
          if (u.problems.length) wrong.push(`${who}: ${u.problems}`);
        } finally {
          await u.close();
          for (const k of (await ok('/api/keys', { as: 'user' })).keys) if (k.name.startsWith('QA ')) await call(`/api/keys/${k.id}`, { as: 'user', method: 'DELETE' });
        }
      }
    } finally { await call(`/api/permissions/users/${process.env.USER_ID}`, { method: 'PUT', body: { permissions: was.length ? was : ['sign_in'] } }); }
    assert(!wrong.length, wrong.join('\n'));
  });
  await journey('settings → API keys: every step fits a phone and speaks Bokmål and Nynorsk, in both layouts', async () => {
    for (const [lang, layout] of [['nb-NO', 'finstats'], ['nn-NO', 'simple'], ['en-GB', 'simple']]) {
      const u = await open(process.env.ADMIN_TOKEN, 390, 800, lang), { page: p } = u;
      const look = async (step) => { const found = [...u.problems, ...(await audit(p))]; assert(!found.length, `${lang}, ${layout}, ${step}: ${found.join(' | ')}`); };
      try {
        await p.evaluateOnNewDocument((l) => { try { localStorage.setItem('finstats.layout', l); } catch { /* none */ } }, layout);
        await visit(u, '/settings/keys'); await look('the list');
        await toKeyForm(p, 'assistant'); await p.type('#key-name', 'QA phone');
        await p.evaluate(() => document.querySelectorAll('.key-add')[1].click()); await p.type('#key-address-0', '192.168.1.0/24');
        await p.evaluate(() => document.querySelectorAll('.fui-chip--choice')[1].click()); await look('the form');
        await keyForward(p); await look('the summary');
        await keySave(p); await freshKey(p); await wait(300); await look('the new key');
      } finally { await u.close(); for (const k of (await ok('/api/keys')).keys.filter((k) => k.name === 'QA phone')) await call(`/api/keys/${k.id}`, { method: 'DELETE' }); }
    }
  });
  await journey('settings → API keys: a key is kept as a template and started from, its permissions are exported, and an import fills in the form with what may be given', async () => {
    const made = await mint('QA carried', { permissions: ['activity:read', 'watchlist:edit'], people: 'me', ip_allow: ['192.168.1.0/24'] });
    const keysBefore = (await ok('/api/keys')).keys.length;
    try {
      await visit(s, '/settings/keys'); await page.waitForSelector('.key-item');
      // Kept as a template, from the key's menu.
      await keyMenu(page, 'QA carried', 'Save as template…'); await keyQuestion(page);
      eq(await page.$eval('#key-template-name', (e) => e.value), 'QA carried', 'named after the key to begin with');
      await page.$eval('#key-template-name', (e) => { e.value = ''; }); await page.type('#key-template-name', 'QA template');
      await press(page, '.fui-modal button', 'Save template');
      await until(() => page.$eval('#keys [role=status]', (e) => /“QA template” is saved as a template/.test(e.textContent)), 'what was done, said');
      // It stands among one's own, in words, and a key starts from it with its permissions and nothing else of the key.
      await page.evaluate(() => document.querySelector('#key-new a').click()); await keyStep(page, '.key-templates', 'what to start from');
      const own = await page.$eval('#key-templates-saved', (e) => e.innerText);
      assert(/QA template/.test(own) && /Activity: Read and Watchlist: Edit/.test(own), own);
      await page.click('#key-templates-saved [data-template]'); await keyStep(page, '#key-form', 'the form');
      eq([await permissionRows(page), await page.$eval('#key-name', (e) => e.value), !!(await page.$('#key-address-0'))], [[['activity', 'Read'], ['watchlist', 'Edit']], '', false], 'the template’s permissions');
      assert(/Filled in from “QA template”/.test(await page.$eval('.key-stage', (e) => e.innerText)), 'and where they came from');
      // Exported from the summary: what it may do, never a secret.
      await page.type('#key-name', 'QA from template'); await keyForward(page);
      await press(page, '.key-form__more button', 'Export…'); await keyQuestion(page);
      const out = JSON.parse(await page.$eval('.key-export pre', (e) => e.textContent));
      eq([out.format, out.name, out.permissions, out.people, Object.keys(out).some((k) => /key|secret|token/.test(k))], ['finstats-key-permissions', 'QA from template', ['activity:read', 'watchlist:edit'], 'me', false]);
      assert(await page.evaluate(() => [...document.querySelectorAll('.fui-modal button')].some((b) => b.textContent.trim() === 'Download')), 'a file of it is offered');
      await press(page, '.fui-modal button', 'Close');
      // Exported from a key in the list, its addresses with it.
      await visit(s, '/settings/keys'); await page.waitForSelector('.key-item');
      await keyMenu(page, 'QA carried', 'Export permissions…'); await keyQuestion(page);
      const carried = await page.$eval('.key-export pre', (e) => e.textContent);
      eq(JSON.parse(carried).ip_allow, ['192.168.1.0/24']);
      assert(!/fs_[0-9a-f]{8}/.test(carried), 'the secret is in the export');
      await press(page, '.fui-modal button', 'Close');
      // Imported: something else is refused where it was typed, an export fills in the form, and what is unknown here is left out and said.
      await visit(s, '/settings/keys/new'); await page.click('#key-import'); await keyQuestion(page);
      await page.type('#key-import-text', 'not an export'); await press(page, '.fui-modal button', 'Fill in the form');
      assert(/not an export of a key/.test(await until(() => page.$eval('#key-import-err', (e) => e.textContent).catch(() => ''), 'the refusal')), 'refused in the dialog');
      await page.$eval('#key-import-text', (e, v) => { e.value = v; }, JSON.stringify({ ...JSON.parse(carried), name: 'QA imported', permissions: ['activity:read', 'time_travel:edit', 'library:read'], people: 'everyone', ip_deny: ['192.168.1.19'] }));
      await press(page, '.fui-modal button', 'Fill in the form'); await keyStep(page, '#key-form', 'the form');
      eq([await page.$eval('#key-name', (e) => e.value), await permissionRows(page), await page.$$eval('.key-address input', (es) => es.map((e) => e.value)), await page.$$eval('.key-address select', (es) => es.map((e) => e.value)), await page.$eval('#key-whose', (e) => e.value)],
        ['QA imported', [['activity', 'Read'], ['library', 'Read']], ['192.168.1.0/24', '192.168.1.19'], ['allow', 'deny'], 'everyone'], 'the form as the export says');
      assert(/Left out/.test(await page.$eval('#key-form .fui-callout', (e) => e.innerText)) && /time_travel:edit/.test(await page.$eval('#key-form .fui-callout', (e) => e.innerText)), 'what was left out is said');
      eq((await ok('/api/keys')).keys.length, keysBefore, 'nothing is made by an import');
      // An address opened without the import begins again.
      await page.reload({ waitUntil: 'networkidle2' }); await keyStep(page, '.key-templates', 'the start, after a reload');
      // The template is removed, once asked.
      await page.click('#key-templates-saved .key-row__remove'); await keyQuestion(page);
      assert(/Keys made from it stay as they are/.test(await page.$eval('.fui-modal', (e) => e.innerText)), 'what removing does is said first');
      await press(page, '.fui-modal button', 'Remove');
      await until(async () => !(await page.$('#key-templates-saved')), 'the template to go');
      eq((await ok('/api/keys/permissions')).saved.some((t) => t.name === 'QA template'), false);
    } finally {
      await call(`/api/keys/${made.json.id}`, { method: 'DELETE' });
      for (const t of (await ok('/api/keys/permissions')).saved.filter((t) => t.name === 'QA template')) await call(`/api/keys/templates/${t.id}`, { method: 'DELETE' });
    }
  });
  await journey('settings: the settings failing to load once says so, and Try again draws the section', async () => {
    const u = await open(process.env.ADMIN_TOKEN, 1280, 900); let fail = 0;
    try {
      await u.page.setRequestInterception(true);
      u.page.on('request', (r) => (r.method() === 'GET' && new URL(r.url()).pathname === '/api/settings' && fail-- > 0
        ? r.respond({ status: 500, contentType: 'application/json', body: '{"error":"The database is busy"}' }).catch(() => {}) : r.continue().catch(() => {})));
      await visit(u, '/settings/keys'); await u.page.waitForSelector('#keys');
      fail = 1;
      await u.page.evaluate(() => document.querySelector('.fui-sections__nav a[href="/settings/collection"]').click());
      await until(() => u.page.$('main .fui-error'), 'the failure, said');
      await u.page.evaluate(() => document.querySelector('main .fui-error button').click());
      await until(() => u.page.$('main .fui-setting-row'), 'the section, drawn by Try again');
      assert(!(await u.page.$('main .fui-error')), 'the error is still there');
      // And a second failure is said again, not left as a skeleton.
      await u.page.evaluate(() => document.querySelector('.fui-sections__nav a[href="/settings/keys"]').click()); await u.page.waitForSelector('#keys');
      fail = 2;
      await u.page.evaluate(() => document.querySelector('.fui-sections__nav a[href="/settings/collection"]').click());
      await until(() => u.page.$('main .fui-error'), 'the first failure');
      await u.page.evaluate(() => document.querySelector('main .fui-error button').click());
      await wait(1200);
      assert(await u.page.$('main .fui-error') && !(await u.page.$('main .fui-skeleton')), 'a second failure leaves an error to press, not a skeleton');
      eq(u.problems.filter((p) => p.startsWith('exception')), [], 'a promise nobody caught');
    } finally { await u.close(); }
  });
  await journey('settings → API keys: a new key whose list could not be read is not shown to whoever signs in next on the same tab', async () => {
    // Signed in through the form: signing out ends that session, and the suite's own must stay.
    const u = await open('nobody', 1280, 900), { page: p } = u; let fail = false, secret = null;
    const signIn = async (name) => {
      await until(() => p.$('#password'), 'the sign-in page');
      for (const [sel, v] of [['#username', name], ['#password', 'qa-correct-horse']]) { await p.$eval(sel, (e) => { e.value = ''; }); await p.type(sel, v); }
      await p.keyboard.press('Enter');
      await until(async () => !(await p.$('#password')), `${name} to be signed in`);
    };
    const go = (path) => p.evaluate((to) => { history.pushState({}, '', to); dispatchEvent(new PopStateEvent('popstate')); }, path);
    try {
      await p.goto(BASE + '/login', { waitUntil: 'networkidle2' }); await signIn('alex');
      await p.setRequestInterception(true);
      p.on('request', (r) => (fail && r.method() === 'GET' && new URL(r.url()).pathname === '/api/keys' ? r.respond({ status: 500, contentType: 'application/json', body: '{"error":"The database is busy"}' }).catch(() => {}) : r.continue().catch(() => {})));
      p.on('response', async (r) => { if (r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/keys' && r.status() === 201) secret = (await r.json().catch(() => ({}))).key; });
      await go('/settings/keys'); await until(() => p.$('#key-new a'), 'alex’s keys'); await toKeyForm(p, 'calendar'); await p.type('#key-name', 'QA left behind');
      await keyForward(p); fail = true; await keySave(p);
      await until(() => secret && p.$('main .fui-error'), 'the key made and its list not read');
      fail = false;
      // alex signs out and sam signs in, in the same tab, without a reload in between.
      await p.evaluate(() => document.querySelector('.fui-sections__nav a[href="/settings/account"]').click());
      await until(() => p.$('#sign-out button, button#sign-out'), 'Sign out');
      await p.evaluate(() => (document.querySelector('button#sign-out') || document.querySelector('#sign-out button')).click());
      await signIn('sam');
      await go('/settings/keys'); await until(() => p.$('#keys'), 'sam’s keys');
      const said = await p.$eval('main', (e) => e.textContent);
      assert(!(await p.$('#key-fresh')) && !said.includes(secret) && !said.includes('QA left behind'), 'sam is shown alex’s new key');
    } finally {
      await u.close();
      for (const k of (await ok('/api/keys')).keys.filter((k) => k.name === 'QA left behind')) await call(`/api/keys/${k.id}`, { method: 'DELETE' });
    }
  });
  await journey('settings → Unlinked media: a list that could not be read says so, not that everything is linked', async () => {
    const u = await open(process.env.ADMIN_TOKEN, 1280, 900);
    try {
      await u.page.setRequestInterception(true);
      u.page.on('request', (r) => (r.method() === 'GET' && new URL(r.url()).pathname === '/api/library/missing' ? r.respond({ status: 500, contentType: 'application/json', body: '{"error":"The database is busy"}' }).catch(() => {}) : r.continue().catch(() => {})));
      await u.page.goto(BASE + '/settings/unlinked', { waitUntil: 'networkidle2' });
      await until(() => u.page.$('#unlinked .fui-error, #unlinked .locate-done, #unlinked .fui-empty'), 'the page to say something');
      assert(await u.page.$('#unlinked .fui-error') && !(await u.page.$('#unlinked .locate-done')), 'a failed read is said to be “all linked”');
    } finally { await u.close(); }
  });
  await journey('the app: a layout that fails to load offers to try again instead of the spinner for good', async () => {
    const u = await open(process.env.ADMIN_TOKEN, 1280, 900);
    try {
      await u.page.setRequestInterception(true);
      u.page.on('request', (r) => (/\/assets\/js\/chunks\/app-[A-Z0-9]+\.js/.test(new URL(r.url()).pathname) ? r.abort().catch(() => {}) : r.continue().catch(() => {})));
      await u.page.goto(BASE + '/', { waitUntil: 'networkidle2' });
      const offered = await until(() => u.page.evaluate(() => { const b = [...document.querySelectorAll('#app button')].find((x) => /Try again/.test(x.textContent)); return b ? document.querySelector('#app').innerText : null; }), 'a way to try again').catch(() => null);
      assert(offered && /responding/i.test(offered), `the page after its layout failed to load: ${offered}`);
    } finally { await u.close(); }
  });
  await journey('settings → API and MCP: the MCP server has its address, its lines and a way to a key for it; the finder and the old links find it all', async () => {
    await visit(s, '/settings/keys#mcp');
    const here = new URL(BASE).origin, said = await page.$eval('#mcp', (e) => e.innerText);
    assert(said.includes(`${here}/mcp`) && said.includes('Bearer fs_…') && /"mcpServers"/.test(said) && /company behind the assistant/.test(said), `the card: ${said}`);
    for (const word of ['mcp', 'claude', 'assistant']) {
      await page.type('.settings-find', word);
      assert((await until(() => page.$$eval('.settings-hit-label', (es) => es.map((e) => e.textContent)), 'hits')).includes('MCP server'), `“${word}” does not find it`);
      await page.keyboard.press('Escape');
    }
    await press(page, '#mcp a', 'Make a key for an assistant'); await keyStep(page, '#key-form', 'the form');
    const rows = await permissionRows(page);
    assert(rows.length > 3 && rows.some(([g]) => g === 'activity'), `the assistant’s template: ${JSON.stringify(rows)}`);
    for (const hash of ['keys', 'key-new']) { await visit(s, `/settings/keys#${hash}`); assert(await page.$(`#${hash}`), `#${hash} leads nowhere`); }
  });
  await journey('settings → API keys: a key that has run out, one that has not started and one whose maker lost a permission each say so', async () => {
    await visit(s, '/settings/keys'); await page.waitForSelector('.key-item');
    const row = async (n) => (await keyRow(page, n)) || assert(false, `no “${n}” in the list`);
    assert(/Expired/.test(await row('Old laptop script')) && /It stopped working/.test(await row('Old laptop script')), await row('Old laptop script'));
    assert(/Not started/.test(await row('Nightly backup')) && /refused until/.test(await row('Nightly backup')), await row('Nightly backup'));
    const lost = await row('Grafana');
    assert(/Opens less/.test(lost) && /sam no longer holds Server: Read/.test(lost) && /Only the data of sam/.test(lost), lost);
    // Somebody else's: an administrator sees it whole and may revoke it, not change it.
    await keyMenu(page, 'Grafana', 'See what it opens'); await keyStep(page, '.key-full', 'the key');
    assert(/Only its owner can change it/.test(await page.$eval('.key-stage', (e) => e.innerText)) && !(await page.$('#key-form')) && await page.evaluate(() => [...document.querySelectorAll('.key-stage button')].some((b) => /Revoke/.test(b.textContent))), 'to look at and to revoke');
  });
  await journey('server → Audit shows the setting just changed; a viewer has no Audit section, and Settings shows them their keys and nothing to manage', async () => {
    await page.evaluate(async () => { const s = await (await fetch('/api/settings')).json(); await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ min_play_s: s.min_play_s }) }); await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ min_play_s: s.min_play_s + 2 }) }); await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ min_play_s: s.min_play_s }) }); });
    await visit(s, '/server/audit'); await page.waitForSelector('table.audit', { timeout: 8000 });
    const first = await page.$eval('table.audit tbody tr', (e) => e.innerText);
    assert(/min_play_s/.test(first) && /alex/.test(first), `the newest entry: ${first}`);
    const u = await open(process.env.USER_TOKEN, 1440, 900);
    try {
      await visit(u, '/server/audit');
      assert(!/\/server\/audit$/.test(u.page.url()) || !(await u.page.$('table.audit')), 'a viewer reached the audit log');
      await visit(u, '/settings');
      assert(/\/settings\/keys$/.test(u.page.url()), `a viewer’s Settings opens on their keys: ${u.page.url()}`);
      const links = await u.page.$$eval('.fui-sections__nav a', (as) => as.map((a) => a.getAttribute('href')));
      assert(links.includes('/settings/keys') && !links.some((l) => /access|backups|collection|import/.test(l)), `the list for a viewer: ${links.join(' ')}`);
      assert(!u.problems.some((p) => p.startsWith('exception')), u.problems.join('\n'));
    } finally { await u.close(); }
  });
  await journey('settings: every setting explains itself in one breath', async () => {
    // One line under a control states the rule; the essay went. Kept as a budget so the page does
    // not grow back a paragraph at a time.
    for (const key of ['collection', 'network', 'security']) {
      await visit(s, `/settings/${key}`); await page.waitForSelector('.fui-setting-row');
      const long = await page.$$eval('.fui-setting-row .fui-field__help', (els) => els.map((e) => e.textContent.trim()).filter((t) => t.length > 150));
      assert(!long.length, `/settings/${key}: ${long.length} help text(s) over 150 characters, e.g. “${(long[0] || '').slice(0, 60)}…”`);
    }
  });
  await journey('settings: the old anchors still land; #connections opens Connections, #import-jellystat the Import section', async () => {
    await visit(s, '/settings#connections');
    assert(/\/settings\/connections$/.test(page.url()), `#connections landed on ${page.url()}`);
    await page.waitForSelector('#connections');
    await visit(s, '/settings#import-jellystat');
    assert(/\/settings\/import#import-jellystat$/.test(page.url()), `#import-jellystat landed on ${page.url()}`);
    await page.waitForSelector('#import-jellystat .dropzone');
  });
  await journey('settings: “/” finds a setting by a word in any section, and Enter lands on its row', async () => {
    await visit(s, '/settings/access'); await page.waitForSelector('.settings-find');
    await page.keyboard.press('/');
    eq(await page.evaluate(() => document.activeElement.className), 'fui-field__input fui-field__input--search settings-find', 'the slash key does not focus the finder');
    await page.keyboard.type('merge');
    const hits = await until(() => page.$$eval('.settings-hits [role=option]', (els) => els.length ? els.map((e) => e.textContent) : false), 'the finder to offer a match');
    assert(hits.some((t) => /restart/.test(t) && /Collection/.test(t)), `the merge window is not offered with its section: ${hits.join(' | ')}`);
    await page.keyboard.press('Enter');
    await until(() => /\/settings\/collection#merge_window_s$/.test(page.url()), 'Enter to open the Collection section at the row');
    await page.waitForSelector('#merge_window_s.is-hit', { timeout: 8000 });
    const top = await page.$eval('#merge_window_s', (e) => e.getBoundingClientRect().top);
    assert(top >= 0 && top < 900, `the row is not on screen (top ${top})`);
  });
  await journey('a title with enough plays shows where people stop, with a table twin; one with too few does not', async () => {
    const film = sql("select id from items where name='Northern Static' and type='Movie'");
    await visit(s, `/items/${film}?days=0`); await page.waitForSelector('.chart-retention svg', { timeout: 8000 });
    const cardEl = await page.evaluateHandle(() => document.querySelector('.chart-retention').closest('.fui-card'));
    const text = await cardEl.evaluate((e) => e.innerText);
    assert(/Where people stop/.test(text), 'the card is not titled');
    assert(/measured exactly/.test(text), 'the card does not say how many stops were measured and how many estimated');
    assert(/Rewinds/.test(text), 'the legend does not name the rewinds');
    await cardEl.evaluate((e) => [...e.querySelectorAll('button')].find((b) => /Table/.test(b.textContent)).click());
    const rows = await cardEl.evaluate((e) => e.querySelectorAll('tbody tr').length);
    assert(rows >= 10, `the table twin has ${rows} rows`);
    const few = sql("select id from items where name='Quiet Reel' and type='Movie'");
    await visit(s, `/items/${few}?days=0`);
    eq(await page.$eval('h1', (e) => e.textContent.trim()), 'Quiet Reel', 'the page the curve check ran on');
    if (await page.$('.chart-retention')) {
      // Seen only in full runs, under load: say what the title's plays were at that moment, and what the API said.
      const plays = sql(`select group_concat(source || ':' || user_id || ':' || started_at || ':' || duration_s || ':' || coalesce(position_s, '') || ':' || active, ' | ') from playbacks where item_id = '${few}'`);
      const ins = await page.evaluate(async (u) => { const r = await fetch(u); const j = await r.json(); return j.insights ? { plays: j.insights.plays, points: (j.insights.curve || []).length } : null; }, `/api/items/${few}?days=0`);
      assert(false, `a curve is drawn from fewer than three plays; the title's plays now: ${plays}; the API says ${JSON.stringify(ins)}`);
    }
  });
  await journey('a show draws who keeps watching, episode by episode, and says how many finished each', async () => {
    await visit(s, `/items/${series}?days=0`);
    const text = await page.$eval('main', (e) => e.innerText);
    assert(/Who keeps watching/.test(text), 'no retention card on a show');
    assert(await page.$('.fui-card svg'), 'the card has no chart');
    await page.evaluate(() => { const d = document.querySelector('details.season'); if (d) d.open = true; });
    const heads = await page.$$eval('table.episodes thead th', (els) => els.map((e) => e.textContent.trim()));
    assert(heads.includes('Finished'), `the episodes table has no Finished column: ${heads.join(' | ')}`);
  });
  await journey('a show with two dozen languages keeps them to a line each in the hero and lists every one, with its episodes, in a card of its own', async () => {
    // A long show (Family Guy on a real server) listed every language in the hero, each partial one
    // with "(n of m episodes)", and pushed the poster and the artwork down a screen.
    const many = sql("select id from items where name='The Rookery' and type='Series'");
    const cov = (await call(`/api/items/${many}?days=0`)).json.item.language_coverage;
    assert(cov && cov.subtitles.length >= 20 && cov.audio.length >= 4, `the fixture gives The Rookery too few languages: ${JSON.stringify(cov)}`);
    for (const [w, ht] of [[1440, 900], [390, 800]]) {
      const v = await open(process.env.ADMIN_TOKEN, w, ht);
      try {
        await visit(v, `/items/${many}?days=0`);
        const box = await v.page.$eval('.item-hero', (e) => { const b = e.querySelector('.item-langs-box'); const r = e.getBoundingClientRect(); return b && { h: b.getBoundingClientRect().height, lines: b.querySelectorAll('.item-langs').length, jump: !!b.querySelector('a[href="#languages"]'),
          cut: [...b.querySelectorAll('.item-langs-label, .item-langs-more')].filter((x) => { const q = x.getBoundingClientRect(); return q.left < r.left || q.right > r.right + 0.5; }).map((x) => x.textContent) }; });
        assert(box, `the hero says nothing about languages at ${w} px`);
        eq(box.lines, 2, 'one line for audio and one for subtitles');
        assert(box.h <= 56, `the languages take ${Math.round(box.h)} px of the hero at ${w} px`);
        assert(box.jump, 'the hero does not point at the rest of the languages');
        eq(box.cut, [], `the hero cuts off part of a language line at ${w} px`);
        const listed = await v.page.$$eval('#languages [data-lang]', (els) => els.map((e) => `${e.dataset.kind}:${e.dataset.lang}:${e.dataset.episodes}`));
        eq(listed.sort(), [...cov.audio.map((r) => `audio:${r.code}:${r.episodes}`), ...cov.subtitles.map((r) => `subtitles:${r.code}:${r.episodes}`)].sort(), 'the Languages card lists every language with its episodes');
        const text = await v.page.$eval('#languages', (e) => e.innerText);
        assert(/Spanish/.test(text) && new RegExp(`40 of ${cov.episodes}`).test(text), `a partial dub does not say how far it goes: ${text.slice(0, 200)}`);
      } finally { await v.close(); }
    }
    const film = sql("select id from items where type='Movie' and audio_languages like '%fra%' limit 1");
    await visit(s, `/items/${film}?days=0`);
    const hero = await page.$eval('.item-hero .item-langs-box', (e) => e.innerText);
    assert(/French/.test(hero) && /Norwegian/.test(hero), `a film with a few languages names them all in the hero: ${hero}`);
    assert(!(await page.$('#languages')), 'a film whose languages all fit in the hero repeats them in a card');
  });
  await journey('a title’s file path takes the whole width of the File card, not one narrow cell of its grid', async () => {
    // 2.0.7: the path was one 190 px cell of the facts grid: on a real title nine lines tall beside a row left empty.
    await visit(s, `/items/${movie}?days=0`);
    const m = await page.evaluate(() => {
      const path = [...document.querySelectorAll('.fui-facts .fui-facts__item')].find((x) => x.querySelector('dt').textContent === 'Path');
      if (!path) return null;
      const grid = path.closest('.fui-facts').getBoundingClientRect(), cell = path.getBoundingClientRect();
      return { grid: Math.round(grid.width), cell: Math.round(cell.width), left: Math.round(cell.left - grid.left) };
    });
    assert(m, 'no Path on the File card of a title an administrator opens');
    assert(m.left === 0 && Math.abs(m.cell - m.grid) <= 2, `the path is ${m.cell} px of a ${m.grid} px card, ${m.left} px in`);
    // The same squeeze on the Server page: Jellyfin's folders.
    await visit(s, '/server');
    const folders = await page.evaluate(() => [...document.querySelectorAll('.fui-facts .fui-facts__item')].filter((x) => / folder$/.test(x.querySelector('dt').textContent)).map((x) => {
      const grid = x.closest('.fui-facts').getBoundingClientRect(), cell = x.getBoundingClientRect();
      return { name: x.querySelector('dt').textContent, full: Math.abs(cell.width - grid.width) <= 2 && Math.round(cell.left - grid.left) === 0 };
    }));
    assert(folders.length > 0, 'the Server page shows no folders');
    for (const f of folders) assert(f.full, `${f.name} is one cell of the grid, not a row of its own`);
  });
  await journey('a hero whose text outgrows its poster keeps the poster beside the title, not at the bottom', async () => {
    // The hero aligned both columns to the bottom, so a long synopsis, a crowd of studios and the
    // languages left the poster down beside the last line of text, under empty artwork.
    const tall = sql("select id from items where name='The Rookery' and type='Series'");
    await visit(s, `/items/${tall}?days=0`);
    const m = await page.$eval('.item-hero', (e) => { const r = (x) => { const b = e.querySelector(x).getBoundingClientRect(); return { top: b.top, height: b.height }; }; return { poster: r('.fui-poster--lg'), text: r('.item-hero-text'), title: r('h1') }; });
    assert(m.text.height > m.poster.height, `the fixture's hero text (${Math.round(m.text.height)} px) is not taller than its poster (${Math.round(m.poster.height)} px)`);
    assert(m.poster.top <= m.title.top + 4, `the poster starts ${Math.round(m.poster.top - m.title.top)} px below the title`);
  });
  await journey('playback names the file that never plays; somebody who may only see themselves gets no such list', async () => {
    await visit(s, '/playback?days=0');
    const text = await page.$eval('main', (e) => e.innerText);
    assert(/Files that never play/.test(text) && /Broken Reel/.test(text), 'the broken file is not listed');
    assert(/Most rewound/.test(text) && /Northern Static/.test(text), 'the most rewound film is not listed');
    assert(/Subtitles switched on/.test(text) && /Paper Moons/.test(text), 'the subtitled film is not listed');
    const u = await open(process.env.USER_TOKEN, 1440, 900);
    try {
      await visit(u, '/playback?days=0');
      const t = await u.page.$eval('main', (e) => e.innerText);
      assert(!/Files that never play|Broken Reel|Most rewound|Subtitles switched on/.test(t), 'the file lists are shown to somebody who may only see themselves');
      assert(!u.problems.some((p) => p.startsWith('exception')), u.problems.join('\n'));
    } finally { await u.close(); }
  });
  await journey('an administrator finds Pipeline in the menu even with nothing connected yet', async () => {
    await visit(s, '/');   // a page of FinStats to ask from, also when this journey is run alone
    // Switch every connection off for a moment: this is what a fresh install looks like.
    const all = await page.evaluate(async () => (await (await fetch('/api/services')).json()).services);
    const set = (id, enabled) => page.evaluate(async (id, enabled) => fetch(`/api/services/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }) }), id, enabled);
    try {
      for (const svc of all) await set(svc.id, false);
      await visit(s, '/');
      const links = await page.$$eval('.fui-desktop-nav__link', (els) => els.map((e) => e.getAttribute('href')));
      assert(links.includes('/pipeline'), 'the one person who can connect a service cannot find the page: ' + links.join(' '));
      await visit(s, '/pipeline');
      const text = await page.$eval('main', (e) => e.innerText);
      assert(/Nothing is connected yet/.test(text) && /Add a connection/.test(text), text.slice(0, 200));
    } finally {
      for (const svc of all) await set(svc.id, svc.enabled);
    }
    await visit(s, '/pipeline?tab=requests'); await page.waitForSelector('table.requests tbody tr');
  });
  await journey('pipeline: the tabs switch, requests sort on the server and survive a reload, and a title opens', async () => {
    await visit(s, '/pipeline?tab=requests');
    await page.waitForSelector('table.requests tbody tr');
    const names = () => page.$$eval('table.requests .req-title-name', (els) => els.map((e) => e.textContent.replace(/\s*\(\d{4}\)$/, '')));
    await page.evaluate(() => [...document.querySelectorAll('table.requests th button')].find((b) => b.textContent.includes('Title')).click());
    await wait(700); const asc = await names(); eq([...asc].sort((a, b) => a.localeCompare(b)).join(), asc.join(), 'not sorted by title');
    assert(/sort=title/.test(page.url()), page.url());
    await page.reload({ waitUntil: 'networkidle0' }); await page.waitForSelector('table.requests tbody tr'); eq((await names()).join(), asc.join(), 'the order was lost on reload');
    await page.evaluate(() => document.querySelector('table.requests a.req-title').click()); await wait(900); assert(/\/items\//.test(page.url()), page.url());
    await visit(s, '/pipeline?tab=upcoming'); await page.waitForSelector('.agenda-day');
    assert((await page.$eval('main', (e) => e.innerText)).includes('You watch this'), 'nobody follows anything');
  });
  await journey('pipeline: the downloads tab shows the live list and the dashboard says what is arriving', async () => {
    await visit(s, '/pipeline?tab=downloads'); await page.waitForSelector('.dl-row');
    const text = await page.$eval('.dl-wrap', (e) => e.innerText);
    for (const want of ['Low Orbit', 'Season 3 · 3 episodes', 'Importing', 'Stalled', 'qBittorrent']) assert(text.includes(want), `${want} is missing: ${text}`);
    const bar = await page.$eval('.dl-row .dl-bar', (e) => [e.getAttribute('role'), e.getAttribute('aria-valuenow'), e.firstElementChild.style.width]);
    eq(bar[0], 'progressbar'); assert(Number(bar[1]) > 0 && bar[2].endsWith('%'), bar.join());
    await visit(s, '/'); await page.waitForSelector('.dl-card .dl-row');
    assert((await page.$eval('.dl-card', (e) => e.innerText)).includes('Downloading now'), 'no dashboard section');
  });
  at = 3;   // a cut: the backup opens a page of its own
  await journey('a backup downloads completely in the browser', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finstats-qa-dl-'));
    const cdp = await page.createCDPSession(); await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, eventsEnabled: true, browserContextId: page._ctxId });
    let state = null; cdp.on('Browser.downloadProgress', (e) => { if (e.state !== 'inProgress') state = e; });
    await visit(s, '/settings/backups');
    // The section draws after its settings arrive: the button is waited for, not assumed.
    await until(() => page.evaluate(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Back up now')), 'the Back up now button');
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Back up now').click());
    await page.waitForSelector('table.backups a[download]', { timeout: 20000 }); await page.evaluate(() => document.querySelector('table.backups a[download]').click());
    for (let i = 0; i < 60 && !state; i++) await wait(100);
    try { assert(state, 'the browser never reported the download'); eq(state.state, 'completed'); const f = fs.readdirSync(dir)[0]; const onDisk = fs.statSync(path.join(process.env.QA_DATA, 'backups', f)).size; eq(fs.statSync(path.join(dir, f)).size, onDisk, 'size'); }
    finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  await journey('a title, a name or a device that is really markup is shown as text and never run', async () => {
    // Everything on these pages comes from Jellyfin, and Jellyfin hands over whatever a file is called.
    // The rule in the code is that API strings reach the DOM through h()/textContent only; this is that
    // rule proved from outside, in a browser, rather than grepped for. Two locks are checked separately:
    // the markup never becomes elements, and, if it ever did, the CSP still refuses to run it.
    const write = (q) => execFileSync('sqlite3', [process.env.QA_DB, q], { encoding: 'utf8' });
    const q = (v) => `'${v.replace(/'/g, "''")}'`;
    const PAYLOAD = '<img src=x onerror="window.__xss=1">';
    const NASTY = {
      item: `Kitchen ${PAYLOAD} Rules`,
      client: '"><svg onload="window.__xss=1">',
      device: '</title><script>window.__xss=1</script>',
      library: 'Films javascript:window.__xss=1',
    };
    // What "markup became elements" looks like, wherever it is asked.
    const sniff = () => ({
      ran: typeof window.__xss !== 'undefined',
      injected: document.querySelectorAll('main img[src="x"], main svg[onload], main script, main [onerror], main [onload]').length,
      jsHref: [...document.querySelectorAll('a[href]')].filter((a) => /^javascript:/i.test(a.getAttribute('href'))).length,
    });
    const play = sql(`select id from playbacks where item_id = '${movie}' order by id desc limit 1`);
    const before = {
      item: sql(`select name from items where id = '${movie}'`),
      client: sql(`select coalesce(client, '') from playbacks where id = ${play}`),
      device: sql(`select coalesce(device_name, '') from playbacks where id = ${play}`),
      library: sql(`select name from libraries where id = '${library}'`),
      playName: sql(`select item_name from playbacks where id = ${play}`),
    };
    try {
      write(`UPDATE items SET name = ${q(NASTY.item)} WHERE id = '${movie}';
             UPDATE playbacks SET item_name = ${q(NASTY.item)}, client = ${q(NASTY.client)}, device_name = ${q(NASTY.device)} WHERE id = ${play};
             UPDATE libraries SET name = ${q(NASTY.library)} WHERE id = '${library}';`);
      for (const route of [`/items/${movie}?days=0`, '/activity?days=0', '/libraries', `/libraries/${library}?days=0`, '/playback?days=0', '/']) {
        await visit(s, route);
        const found = await page.evaluate(sniff);
        assert(!found.ran, `${route}: the payload ran`);
        eq(found.injected, 0, `${route}: markup from data became elements`);
        eq(found.jsHref, 0, `${route}: a javascript: link was built from data`);
        assert(!s.problems.length, `${route}: ${s.problems.join('; ')}`);
      }
      // Shown, and shown whole: the angle brackets are on the screen as characters, which is also the
      // proof that the payload reached the page at all and the loop above was not looking at nothing.
      await visit(s, `/items/${movie}?days=0`);
      const shown = await page.evaluate(() => document.querySelector('main').innerText);
      assert(shown.includes(PAYLOAD), `the title is not shown as written: ${shown.slice(0, 120)}`);
      // …and through the search, where a name is matched and highlighted, not only printed.
      await visit(s, '/');
      await page.keyboard.down('Control'); await page.keyboard.press('Space'); await page.keyboard.up('Control');
      await page.waitForSelector('.fui-search__input', { timeout: 5000 });
      await page.keyboard.type('Kitchen'); await wait(900);
      const palette = await page.evaluate(sniff);
      assert(!palette.ran, 'the payload ran in the search');
      eq(palette.injected, 0, 'the search turned a name into markup');
      // The check proves itself: put the same payload in by the one route the rule forbids and the
      // sniff above must light up. Without this, a selector that stopped matching would read as a pass.
      const planted = await page.evaluate((html) => {
        document.querySelector('main').insertAdjacentHTML('beforeend', html);
        return document.querySelectorAll('main img[src="x"], main [onerror]').length;
      }, PAYLOAD);
      assert(planted > 0, 'the check cannot see markup even when it is there: it proves nothing');
    } finally {
      write(`UPDATE items SET name = ${q(before.item)} WHERE id = '${movie}';
             UPDATE playbacks SET item_name = ${q(before.playName)}, client = ${q(before.client)}, device_name = ${q(before.device)} WHERE id = ${play};
             UPDATE libraries SET name = ${q(before.library)} WHERE id = '${library}';`);
    }
  });
  await journey('and if markup ever did get through, the CSP still refuses to run it', async () => {
    // The second lock, on its own: every way an injected string could become code is put to the page
    // and none of them runs. The browser says why, which is how this stays honest: a page served
    // without the header would light all four up.
    await visit(s, '/activity?days=0');
    s.problems.length = 0;
    const refused = [];
    page.on('console', function once(m) { if (m.type() === 'error') refused.push(m.text()); });
    await page.evaluate(() => {
      const m = document.querySelector('main');
      m.insertAdjacentHTML('beforeend', '<img src=x onerror="window.__a=1">');
      m.insertAdjacentHTML('beforeend', '<svg onload="window.__b=1"></svg>');
      m.insertAdjacentHTML('beforeend', '<script>window.__c=1<\/script>');
      const a = document.createElement('a'); a.href = 'javascript:window.__d=1'; a.textContent = 'x'; m.appendChild(a); a.click();
    });
    await wait(700);
    const ran = await page.evaluate(() => ['__a', '__b', '__c', '__d'].filter((k) => typeof window[k] !== 'undefined'));
    eq(ran, [], `these ran despite the CSP: ${ran.join(', ')}`);
    assert(refused.some((t) => /Content Security Policy/i.test(t)), 'nothing was refused, so the header may not be doing anything');
    await visit(s, '/activity?days=0');            // leave the page as it was found
    return `${refused.filter((t) => /Content Security Policy/i.test(t)).length} refusals by the header`;
  });
  await journey('settings → public profile: hidden until an administrator allows it; then a viewer publishes, gets the link, resets it, and the administrator can take it down', async () => {
    const u = await open(process.env.USER_TOKEN, 1440, 900);
    try {
      await visit(u, '/settings');
      let links = await u.page.$$eval('.fui-sections__nav a', (as) => as.map((a) => a.getAttribute('href')));
      assert(!links.includes('/settings/public'), 'offered before anyone allowed it');
      // The administrator's switch, in the same section.
      await visit(s, '/settings/public'); await page.waitForSelector('#public_profiles', { timeout: 8000 });
      await page.click('#public_profiles [role=switch], #public_profiles button[role=switch], #public_profiles .toggle');
      await until(async () => (await call('/api/settings')).json.public_profiles === true, 'the switch to save');
      await u.page.reload({ waitUntil: 'networkidle2' });
      links = await u.page.$$eval('.fui-sections__nav a', (as) => as.map((a) => a.getAttribute('href')));
      assert(links.includes('/settings/public'), `offered once allowed: ${links.join(' ')}`);
      await visit(u, '/settings/public'); await u.page.waitForSelector('#pub-form', { timeout: 8000 });
      assert(!(await u.page.$('#public_profiles')), 'a viewer has no server switch');
      // Like every switch in Settings, each one saves itself; the name saves when you leave the field.
      assert(!(await u.page.$('#pub-form button[type=submit]')), 'a Save button beside switches that save themselves');
      await u.page.type('#pub-name', 'Sam S.'); await u.page.keyboard.press('Tab');
      await until(async () => (await call('/api/me/public-profile', { as: 'user' })).json.display_name === 'Sam S.', 'the name to save on leaving the field');
      for (const id of ['#pub-published', '#pub-totals', '#pub-habits']) {
        await u.page.click(id);
        await until(() => u.page.$eval(`${id}-row .saved-note`, (e) => /Saved/.test(e.textContent)).catch(() => false), `${id} to say it saved`);
      }
      const saved = (await call('/api/me/public-profile', { as: 'user' })).json;
      assert(saved.published && saved.sections.totals && saved.sections.habits && !saved.sections.recap, JSON.stringify(saved));
      const link = await until(() => u.page.$eval('.pub-link code', (e) => e.textContent).catch(() => false), 'the link to appear');
      // The preview follows a change at once: the browser keeps a card for an hour, so its address must change.
      const before = await u.page.$eval('.pub-preview img', (i) => i.getAttribute('src'));
      await u.page.click('#pub-totals');
      await until(async () => (await u.page.$eval('.pub-preview img', (i) => i.getAttribute('src')).catch(() => before)) !== before, 'the preview to be drawn again');
      assert(/\/u\/[A-Za-z0-9]{22}$/.test(link), link);
      assert(await u.page.$('.pub-link .fui-copy__button'), 'a copy button');
      assert(await u.page.$('.pub-preview img[src*="/card.png"]'), 'the card, previewed');
      const r = await call(link.replace(/^https?:\/\/[^/]+/, ''), { as: null, headers: { Accept: 'text/html' } });
      eq(r.status, 200, 'the link opens signed out');
      // The page stands outside the app: a browser that chose Simple mode for FinStats sees it as anyone does.
      await u.page.evaluate(() => localStorage.setItem('finstats.layout', 'simple'));
      await u.page.goto(BASE + link.replace(/^https?:\/\/[^/]+/, ''), { waitUntil: 'networkidle2' });
      eq(await u.page.evaluate(() => [document.documentElement.dataset.layout || '', !!document.querySelector('link[href*="simple"]')]), ['', false], 'Simple mode reached the public page');
      await u.page.evaluate(() => localStorage.removeItem('finstats.layout'));
      // Read in the language chosen in FinStats, the public page asks the server in it too, or its persona came in the browser's.
      await u.page.evaluate(() => localStorage.setItem('finstats.language', 'nb-NO'));
      const asked = new Promise((ok) => u.page.on('request', (q) => { if (/\/api\/public\//.test(q.url())) ok(q.headers()['x-finstats-language']); }));
      await u.page.goto(BASE + link.replace(/^https?:\/\/[^/]+/, ''), { waitUntil: 'networkidle2' });
      eq(await Promise.race([asked, new Promise((ok) => setTimeout(() => ok('no request'), 5000))]), 'nb-NO', 'the public page asked in the browser’s language');
      await u.page.evaluate(() => localStorage.removeItem('finstats.language'));
      await visit(u, '/settings/public'); await u.page.waitForSelector('.pub-link code', { timeout: 8000 });
      // Reset asks first, then the old link is gone.
      await u.page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /Reset link/.test(b.textContent)).click());
      await until(() => u.page.evaluate(() => !![...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Reset')), 'the confirmation');
      await u.page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Reset').click());
      const fresh = await until(async () => { const t = await u.page.$eval('.pub-link code', (e) => e.textContent).catch(() => null); return t && t !== link ? t : false; }, 'a new link');
      eq((await call(link.replace(/^https?:\/\/[^/]+/, ''), { as: null })).status, 404, 'the old link is gone');
      // The administrator sees who publishes and takes it down.
      await visit(s, '/settings/public'); await page.waitForSelector('table.pub-list', { timeout: 8000 });
      const rows = await page.$$eval('table.pub-list tbody tr', (trs) => trs.map((t) => t.innerText));
      assert(rows.some((r) => /sam/.test(r) && /Sam S\./.test(r)), rows.join(' | '));
      await page.evaluate(() => { const row = [...document.querySelectorAll('table.pub-list tbody tr')].find((r) => /Sam S\./.test(r.innerText)); [...row.querySelectorAll('button')].find((b) => /Take down/.test(b.textContent)).click(); });
      await until(() => page.evaluate(() => !![...document.querySelectorAll('table.pub-list button')].find((b) => b.textContent.trim() === 'Take down')), 'the confirmation');
      await page.evaluate(() => [...document.querySelectorAll('table.pub-list button')].find((b) => b.textContent.trim() === 'Take down').click());
      await until(async () => (await call(fresh.replace(/^https?:\/\/[^/]+/, ''), { as: null })).status === 404, 'the profile to come down');
      const found = [...u.problems, ...s.problems].filter((p) => p.startsWith('exception'));
      assert(!found.length, found.join('\n'));
    } finally {
      await u.close();
      await call('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: false } });
      await call('/api/settings', { method: 'PUT', body: { public_profiles: false } });
    }
  });
  await journey('recap: the year shares as a story of cards and a ZIP, an administrator can switch to the server\'s year, and the new chapters draw', async () => {
    await visit(s, '/recap?year=2025');
    await until(() => page.$('.rc-share'), 'the share button');
    await page.click('.rc-share');
    await until(() => page.$('.story-grid img'), 'the cards');
    const srcs = await page.$$eval('.story-grid img', (i) => i.map((x) => x.getAttribute('src')));
    assert(srcs.length >= 3 && srcs[0].includes('/api/recap/cards/year?') && srcs[0].includes('year=2025'), srcs.join(' '));
    assert(await page.$('.fui-modal a[href*="/api/recap/cards.zip"]'), 'every card as one ZIP');
    await page.keyboard.press('Escape');
    await until(async () => !(await page.$('.story-grid')), 'Esc to close the cards');
    eq(new URL(page.url()).pathname, '/recap', 'Esc closed the cards and kept the page');
    const r = (await call('/api/recap?year=2025')).json;
    for (const [key, id] of [['together', 'rc-together'], ['finished', 'rc-finished'], ['requests', 'rc-asked'], ['versus', 'rc-versus']]) {
      if (r[key]) assert(await page.$(`#${id}`), `${key} has data and no chapter`);
      else assert(!(await page.$(`#${id}`)), `${key} has no data and still a chapter`);
    }
    // The server's year: an administrator's switch, a viewer's nothing.
    await page.evaluate(() => [...document.querySelectorAll('.rc-scope .fui-segmented__option')].find((b) => /Server/.test(b.textContent)).click());
    await until(() => page.url().includes('scope=server'), 'the server\'s year in the address');
    await until(() => page.evaluate(() => /server/i.test(document.querySelector('.rc-hero-title')?.textContent || '')), 'the hero to speak of the server');
    const u = await open(process.env.USER_TOKEN, 1440, 900);
    try {
      await visit(u, '/recap?year=2025');
      assert(!(await u.page.$('.rc-scope')), 'a viewer is offered the server\'s year');
      assert(await u.page.$('.rc-share'), 'a viewer shares their own year too');
    } finally { await u.close(); }
  });
  await journey('Together and Users do not share an icon in the menu', async () => {
    await visit(s, '/');
    const svg = (href) => page.$eval(`nav a[href="${href}"] svg`, (e) => e.innerHTML);
    assert((await svg('/together')) !== (await svg('/users')), 'the same picture for two different pages');
  });
  await journey('a title has an "Open in Jellyfin" button that opens its page there, in a new tab', async () => {
    await visit(s, `/items/${movie}?days=0`);
    const a = await until(() => page.$('a.open-in-jellyfin'), 'the button');
    const [href, target, rel, text] = await a.evaluate((x) => [x.getAttribute('href'), x.target, x.rel, x.textContent.trim()]);
    eq(href, (await call(`/api/items/${movie}?days=0`)).json.item.jellyfin_link);
    eq([target, rel.includes('noopener'), /Jellyfin/.test(text)], ['_blank', true, true]);
  });
  await journey('a published profile opens signed out, at desktop and phone width, and shows what was published and nothing else', async () => {
    const put = async (path, body, as = 'admin', method = 'PUT') => { const r = await call(path, { as, method, body }); eq(r.status, 200, `${path}: ${r.text}`); return r.json; };
    await put('/api/settings', { public_profiles: true });
    try {
      const me = await put('/api/me/public-profile', { published: true, display_name: 'Sam S.', sections: { totals: true, habits: true, recent: true } }, 'user');
      const path = me.url.replace(/^https?:\/\/[^/]+/, '');
      const others = sql(`select group_concat(name, '|') from users where id <> '${process.env.USER_ID}'`).split('|').filter(Boolean);
      const devices = sql(`select group_concat(distinct device_name) from playbacks where user_id = '${process.env.USER_ID}'`).split(',').filter(Boolean);
      for (const [w, h] of [[1440, 900], [390, 800]]) {
        const anon = await open('not-a-session', w, h);
        try {
          await anon.page.goto(BASE + path, { waitUntil: 'networkidle2' });
          await until(() => anon.page.$('.pub-section'), 'the published sections to draw');
          eq(new URL(anon.page.url()).pathname, path, 'never sent to sign in');
          const text = await anon.page.evaluate(() => document.querySelector('main').innerText);
          assert(text.includes('Sam S.'), 'the chosen name');
          for (const n of others.concat(devices)) assert(!text.includes(n), `${n} is on the public page`);
          assert(await anon.page.$('.pub-section .chart.heat svg'), 'the weekday grid, drawn by the same chart as the app');
          assert((await anon.page.$$('.pub-shelf .fui-poster, .pub-shelf img')).length > 0, 'posters of the top titles');
          assert(!(await anon.page.$('.pub-recap')), 'the recap is not published');
          const card = await anon.page.$eval('a.pub-card-link', (a) => a.getAttribute('href'));
          assert(/\/card\.png$/.test(card), `a link to the card: ${card}`);
          assert(!(await anon.page.$('.fui-desktop-nav, .fui-mobile-nav')), 'none of the app around it');
          const found = [...anon.problems, ...(await audit(anon.page))];
          assert(!found.length, `${w}px: ${found.join('\n')}`);
        } finally { await anon.close(); }
      }
      // With the year published: the story, card by card, and all of it as one ZIP.
      await put('/api/me/public-profile', { published: true, display_name: 'Sam S.', sections: { totals: true, habits: true, recap: true } }, 'user');
      for (const [w, h] of [[1440, 900], [390, 800]]) {
        const anon = await open('not-a-session', w, h);
        try {
          await anon.page.goto(BASE + path, { waitUntil: 'networkidle2' });
          await until(() => anon.page.$('.pub-story img'), 'the story cards');
          const srcs = await anon.page.$$eval('.pub-story img', (i) => i.map((x) => x.getAttribute('src')));
          assert(srcs.length >= 3 && srcs[0].endsWith('/recap/year'), srcs.join(' '));
          await anon.page.$eval('.pub-story img', (x) => x.scrollIntoView());   // lazy, as a reader would reach it
          await until(() => anon.page.$eval('.pub-story img', (x) => x.complete && x.naturalWidth === 1080), 'the first card to load at 1080 wide', 20000);
          assert(await anon.page.$('a[href$="/recap.zip"]'), 'the whole story as one ZIP');
          const found = [...anon.problems, ...(await audit(anon.page))];
          assert(!found.length, `${w}px with the year: ${found.join('\n')}`);
        } finally { await anon.close(); }
      }
    } finally {
      await call('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: false } });
      await call('/api/settings', { method: 'PUT', body: { public_profiles: false } });
    }
  });
  await journey('signed out, every page leads to the sign-in form and leaks nothing', async () => {
    const anon = await open('not-a-session', 1440, 900);
    for (const route of ['/', '/settings', `/users/${ADMIN}`]) { await anon.page.goto(BASE + route, { waitUntil: 'networkidle2' }); await wait(400); assert(/\/login/.test(anon.page.url()), `${route} → ${anon.page.url()}`); const t = await anon.page.evaluate(() => document.body.innerText); assert(!/alex|maria|Rookery/.test(t), 'data is visible'); }
    await anon.close();
  });
  await journey('a picture is asked for at an address no browser kept for a week', async () => {
    // Up to 2.0.4 a poster was sent to be kept for a week without asking again: at the same address, a poster
    // replaced in Jellyfin would not reach a browser that had it until that week was out, whatever the server knew.
    // 2.0.5 moved the address (v=2) but still sent a person's portrait that way; 2.0.6 moved it again (v=3).
    const t = await open(process.env.ADMIN_TOKEN, 1440, 900);
    const asked = [];
    t.page.on('request', (r) => { if (/\/api\/img\/(item|user)\//.test(r.url())) asked.push(r.url()); });
    try {
      await visit(t, '/');
      // The posters come with the dashboard's answers, which under a full gate's load may land after the page has.
      await until(() => asked.length, 'the dashboard to ask for a poster');
      const kept = asked.filter((u) => new URL(u).searchParams.get('v') !== '3');
      assert(!kept.length, `${kept.length} of ${asked.length} at an address from before 2.0.6: ${kept[0]}`);
    } finally { await t.close(); }
  });
  const wlNames = () => page.$$eval('.wl-card', (cs) => cs.map((c) => [c.querySelector('.wl-name').textContent.trim(), c.querySelector('.wl-state').textContent.trim()]));
  const wlRemove = (name) => page.evaluate((name) => [...document.querySelectorAll('.wl-card')].find((c) => c.querySelector('.wl-name').textContent.trim() === name).querySelector('.wl-remove').click(), name);
  await journey('watchlist: a film goes on the list from its page, the Watchlist tab of your own profile says where it stands, and it comes off there', async () => {
    const name = sql(`select name from items where id = '${movie}'`);
    await visit(s, `/items/${movie}?days=0`);
    const btn = await until(() => page.$('.item-hero .wl-toggle:not([hidden])'), 'the watchlist button on the title');
    eq(await btn.evaluate((b) => [b.textContent.trim(), b.getAttribute('aria-pressed')]), ['Add to watchlist', 'false']);
    // Side by side with Open in Jellyfin, one row of two buttons of one height: the watchlist one was a size smaller.
    const heights = await page.$$eval('.item-hero .item-open .open-in-jellyfin, .item-hero .item-open .wl-toggle:not([hidden])', (bs) => bs.map((b) => Math.round(b.getBoundingClientRect().height)));
    eq(heights.length, 2, 'both buttons on the title');
    eq(heights[1], heights[0], 'Add to watchlist as tall as Open in Jellyfin');
    await btn.click();
    await until(() => page.$eval('.item-hero .wl-toggle', (b) => b.getAttribute('aria-pressed') === 'true' && b.textContent.trim() === 'On your watchlist'), 'the button to say it is on the list');
    await page.reload({ waitUntil: 'networkidle2' });
    await until(() => page.$eval('.item-hero .wl-toggle', (b) => b.getAttribute('aria-pressed') === 'true'), 'still on the list after a reload');
    await visit(s, `/users/${ADMIN}`);
    eq(await page.$$eval('.entity-tabs a', (a) => a.map((x) => x.textContent.trim())), ['Overview', 'Timeline', 'Watchlist']);
    await page.click('.entity-tabs a[href$="/watchlist"]');
    await until(() => new URL(page.url()).pathname === `/users/${ADMIN}/watchlist`, 'the tab to open the watchlist');
    const got = await until(async () => (await wlNames()).find(([n]) => n === name), `“${name}” on the list`);
    assert(got[1].length > 3, `no state in words: “${got[1]}”`);
    const unwanted = (await wlNames()).find(([n]) => n === 'A Film Nobody Has Yet');
    eq(unwanted && unwanted[1], 'Not on the server');
    assert((await page.$$eval('.wl-group h2', (hs) => hs.length)) >= 2, 'the list is not grouped by where each title stands');
    eq(await page.$eval('.entity-tabs a[aria-current="page"]', (a) => a.textContent.trim()), 'Watchlist');
    await wlRemove(name);
    await until(async () => !(await wlNames()).some(([n]) => n === name), 'the film to come off the list');
    await visit(s, `/items/${movie}?days=0`);
    await until(() => page.$eval('.item-hero .wl-toggle', (b) => b.getAttribute('aria-pressed') === 'false'), 'the title to say it is off the list');
  });
  await journey('watchlist: only your own profile has the tab, and the address of somebody else’s opens yours', async () => {
    await visit(s, `/users/${process.env.USER_ID}`);
    eq(await page.$$eval('.entity-tabs a', (a) => a.map((x) => x.textContent.trim())), ['Overview', 'Timeline']);
    await visit(s, `/users/${process.env.USER_ID}/watchlist`);
    await until(() => new URL(page.url()).pathname === `/users/${ADMIN}/watchlist`, 'somebody else’s watchlist address to open your own');
    await until(async () => (await wlNames()).some(([n]) => n === 'Low Orbit'), 'your own list under your own name');
  });
  await journey('watchlist: a show that is not in the library yet goes on the list from Upcoming, and says when it comes', async () => {
    await visit(s, '/pipeline?tab=upcoming');
    // Paper Lanterns has several episodes on the calendar: one click, and every row of it says so.
    const rows = () => page.$$eval('.up-row', (rs) => rs.filter((r) => r.querySelector('.up-title').textContent === 'Paper Lanterns').map((r) => { const b = r.querySelector('.wl-toggle'); return b && !b.hidden ? b.getAttribute('aria-pressed') : null; }));
    await until(async () => (await rows()).length && (await rows()).every((p) => p === 'false'), 'Paper Lanterns with a watchlist button on every row');
    await page.evaluate(() => [...document.querySelectorAll('.up-row')].find((r) => r.querySelector('.up-title').textContent === 'Paper Lanterns').querySelector('.wl-toggle').click());
    await until(async () => (await rows()).every((p) => p === 'true'), 'every row of it to say it is on the list');
    // Jonas asked for it in Seerr, which comes before a date; an administrator may know who asked.
    await visit(s, `/users/${ADMIN}/watchlist`);
    const got = await until(async () => (await wlNames()).find(([n]) => n === 'Paper Lanterns'), 'Paper Lanterns on the list');
    eq(got[1], 'Requested by jonas');
    await wlRemove('Paper Lanterns');
    await until(async () => !(await wlNames()).some(([n]) => n === 'Paper Lanterns'), 'it to come off again');
    // Somebody who may see only their own activity is not told that anybody asked: for them it is simply coming up.
    const viewer = await open(process.env.USER_TOKEN, 390, 800);
    try {
      const tvdb = sql("select tvdb_id from upcoming where series_title = 'Paper Lanterns' limit 1");
      await visit(viewer, `/users/${process.env.USER_ID}/watchlist`);   // a page of the app, so the request carries the session
      eq(await viewer.page.evaluate(async (tvdb) => (await fetch('/api/me/watchlist', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'Series', tvdb_id: Number(tvdb), title: 'Paper Lanterns' }) })).status, tvdb), 201);
      await visit(viewer, `/users/${process.env.USER_ID}/watchlist`);
      const card = await until(() => viewer.page.$$eval('.wl-card', (cs) => cs.map((c) => [c.querySelector('.wl-name').textContent.trim(), c.querySelector('.wl-state').textContent.trim()]).find(([n]) => n === 'Paper Lanterns')), 'Paper Lanterns on the viewer’s list');
      assert(/^Coming up /.test(card[1]), `the viewer reads “${card[1]}”`);
      assert(!(await viewer.page.evaluate(() => document.querySelector('main').innerText)).includes('jonas'), 'the viewer was told who asked for it');
      const found = [...viewer.problems, ...(await audit(viewer.page))];
      assert(!found.length, found.join('\n'));
      await viewer.page.evaluate(() => document.querySelector('.wl-remove').click());
      await until(() => viewer.page.$('.fui-empty'), 'the viewer’s list to be empty again');
    } finally { await viewer.close(); }
  });
  await journey('watchlist: a title goes on the list from Recently added and from search, and neither leaves the page', async () => {
    await visit(s, '/');
    const btn = await until(() => page.$('.shelf[aria-label^="Recently"] .wl-toggle[aria-pressed="false"]:not([hidden])'), 'a recently added title with a watchlist button');
    const name = await btn.evaluate((b) => b.closest('li').querySelector('.shelf-name').textContent.trim());
    eq(await btn.evaluate((b) => !!b.closest('a')), false, 'the button sits inside the card’s link');
    await btn.click();
    await until(() => btn.evaluate((b) => b.getAttribute('aria-pressed') === 'true'), 'the card to say it is on the list');
    eq(new URL(page.url()).pathname, '/', 'the click opened the title');
    await page.keyboard.down('Control'); await page.keyboard.press('Space'); await page.keyboard.up('Control');
    await until(() => page.evaluate(() => document.activeElement?.classList.contains('fui-search__input')), 'the search to take the focus');
    await page.keyboard.type('rookery');
    await until(() => page.$eval('.fui-search__row.is-active', (o) => o.textContent.includes('The Rookery')).catch(() => false), 'The Rookery to be the first result');
    await until(() => page.$eval('.fui-search__foot', (f) => [...f.children].some((x) => !x.hidden && /watchlist/i.test(x.textContent))).catch(() => false), 'the footer to say how to add it');
    // The row's button is hidden until the list has been asked for again, after the one above was put on it; pressed before that, the
    // keys do nothing.
    await until(() => page.$('.fui-search__row.is-active .wl-toggle:not([hidden])'), 'the row to offer it');
    await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control');
    await until(() => page.$eval('.fui-search__row.is-active .wl-toggle', (b) => b.getAttribute('aria-pressed') === 'true').catch(() => false), 'Ctrl+Enter to put it on the list');
    eq(new URL(page.url()).pathname, '/', 'Ctrl+Enter opened the title');
    await page.keyboard.press('Escape');
    await visit(s, `/users/${ADMIN}/watchlist`);
    const names = (await wlNames()).map(([n]) => n);
    assert(names.includes(name) && names.includes('The Rookery'), `the list has ${names.join(', ')}`);
    for (const n of [name, 'The Rookery']) { await wlRemove(n); await until(async () => !(await wlNames()).some(([x]) => x === n), `${n} to come off`); }
  });
  // Until the list is known a result's button is hidden and Ctrl+Enter presses nothing; the foot said it would all the same.
  await journey('watchlist: search offers its keys only once they work', async () => {
    const own = await open(process.env.ADMIN_TOKEN, 1440, 900), { page: p } = own;
    try {
      await p.setRequestInterception(true); let held = 0;
      p.on('request', async (r) => { if (r.url().endsWith('/api/me/watchlist/keys')) { held++; await wait(1500); } r.continue(); });
      await visit(own, '/settings/system');
      await p.keyboard.down('Control'); await p.keyboard.press('Space'); await p.keyboard.up('Control');
      await until(() => p.evaluate(() => document.activeElement?.classList.contains('fui-search__input')), 'the search');
      await p.evaluate(() => { window.__seen = []; const look = () => { const row = document.querySelector('.fui-search__row.is-active'); if (row?.textContent.includes('The Rookery')) {
        const hint = [...document.querySelectorAll('.fui-search__foot > *')].some((x) => !x.hidden && /watchlist/i.test(x.textContent)), button = !!row.querySelector('.wl-toggle:not([hidden])'); window.__seen.push(`${hint ? 'offered' : 'not offered'}, ${button ? 'there' : 'not there'}`); } requestAnimationFrame(look); }; look(); });
      await p.keyboard.type('rookery');
      await until(() => p.$('.fui-search__row.is-active .wl-toggle:not([hidden])'), 'the row’s button');
      await wait(200); const seen = new Set(await p.evaluate(() => window.__seen));
      assert(held, 'the list was not asked for'); eq([...seen], ['not offered, not there', 'offered, there'], 'the keys at the foot, and the button they press, a frame at a time');
      eq(own.problems, []);
    } finally { await own.close(); }
  });
  await journey('watchlist: what is coming up on the dashboard goes on the list from its card, as it does from Upcoming', async () => {
    await visit(s, '/');
    const btn = await until(() => page.$('.shelf[aria-label^="Coming up"] .wl-toggle[aria-pressed="false"]:not([hidden])'), 'a card coming up with a watchlist button');
    const name = await btn.evaluate((b) => b.closest('li').querySelector('.shelf-name').textContent.trim());
    eq(await btn.evaluate((b) => !!b.closest('a')), false, 'the button sits inside the card’s link');
    await btn.click();
    await until(() => btn.evaluate((b) => b.getAttribute('aria-pressed') === 'true'), 'the card to say it is on the list');
    eq(new URL(page.url()).pathname, '/', 'the click opened the title');
    await visit(s, `/users/${ADMIN}/watchlist`);
    await until(async () => (await wlNames()).some(([n]) => n === name), `${name} on the list`);
    await wlRemove(name);
    await until(async () => !(await wlNames()).some(([n]) => n === name), `${name} to come off`);
  });
  await journey('watchlist: an episode’s page puts its show on the list', async () => {
    const [ep, show] = sql("select e.id, s.name from items e join items s on s.id = e.series_id where e.type = 'Episode' and e.removed = 0 and s.removed = 0 order by e.name limit 1").split('|');
    await visit(s, `/items/${ep}`);
    const btn = await until(() => page.$('.item-hero .wl-toggle:not([hidden])'), 'a watchlist button on the episode');
    eq(await btn.evaluate((b) => [b.textContent.trim(), b.getAttribute('aria-pressed')]), ['Add show to watchlist', 'false']);
    await btn.click();
    await until(() => page.$eval('.item-hero .wl-toggle', (b) => b.getAttribute('aria-pressed') === 'true' && b.textContent.trim() === 'Show is on your watchlist'), 'the button to say the show is on the list');
    await visit(s, `/users/${ADMIN}/watchlist`);
    await until(async () => (await wlNames()).some(([n]) => n === show), `${show} on the list`);
    await wlRemove(show);
    await until(async () => !(await wlNames()).some(([n]) => n === show), `${show} to come off`);
  });
  await journey('watchlist: on the dashboard’s posters the button shows itself to a pointer resting on the card, or to the keyboard', async () => {
    await visit(s, '/');
    for (const shelf of ['Recently', 'Coming up']) {
      const li = await until(() => page.$(`.shelf[aria-label^="${shelf}"] li:has(.wl-toggle:not([hidden]))`), `a ${shelf} card with a watchlist button`);
      const seen = () => li.evaluate((l) => getComputedStyle(l.querySelector('.wl')).opacity);
      await page.mouse.move(0, 0);
      await until(async () => (await seen()) === '0', `the ${shelf} button to stay out of sight`);
      await li.hover();
      await until(async () => (await seen()) === '1', `the ${shelf} button to show while the pointer rests on its card`);
      await page.mouse.move(0, 0);
      await until(async () => (await seen()) === '0', `the ${shelf} button to go again`);
      await li.evaluate((l) => l.querySelector('.wl-toggle').focus());
      await until(async () => (await seen()) === '1', `the ${shelf} button to show to the keyboard`);
      await page.evaluate(() => document.activeElement.blur());
    }
    // A finger rests on nothing: on a touch screen the button is always there.
    const phone = await open(process.env.ADMIN_TOKEN, 390, 800);
    try {
      await phone.page.setViewport({ width: 390, height: 800, hasTouch: true, isMobile: true });
      await visit(phone, '/');
      const li = await until(() => phone.page.$('.shelf[aria-label^="Recently"] li:has(.wl-toggle:not([hidden]))'), 'a card with a watchlist button on a phone');
      await until(async () => (await li.evaluate((l) => getComputedStyle(l.querySelector('.wl')).opacity)) === '1', 'the button to show on a touch screen without a hover');
    } finally { await phone.close(); }
  });
  // A Tautulli backup on disk, as Tautulli's own backup writes one: invented people, one of the library's films, and
  // the secrets its users table really holds.
  const tautulliFile = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-tautulli-'));
    const file = path.join(dir, 'tautulli.db');
    const name = sql(`select name from items where id = '${movie}'`).replace(/'/g, "''");
    const play = (id, ref, user, key, title, kind, start, secs) => `INSERT INTO session_history VALUES (${id}, ${ref}, ${start}, ${start + secs}, ${key}, ${user}, 'plexname', '192.168.1.10', 0, 'Living Room TV', 'Plex for LG', '8.40.0', 'MACHINE-QA', '${kind}', ${secs * 1000});
      INSERT INTO session_history_metadata VALUES (${id}, ${key}, '${title}', '${kind}', NULL, ${secs * 1000}, 0);`;
    execFileSync('sqlite3', [file, `
      CREATE TABLE users (id INTEGER PRIMARY KEY, user_id INTEGER UNIQUE, username TEXT, friendly_name TEXT, email TEXT, user_token TEXT);
      INSERT INTO users(user_id, username, friendly_name, email, user_token) VALUES (101, 'robin.plex', 'Robin', 'robin@example.com', 'QA-PLEX-TOKEN-1'),
        (102, 'kim.plex', 'Kim', 'kim@example.com', 'QA-PLEX-TOKEN-2'), (103, 'nobody.plex', NULL, 'nobody@example.com', 'QA-PLEX-TOKEN-3');
      CREATE TABLE session_history (id INTEGER PRIMARY KEY, reference_id INTEGER, started INTEGER, stopped INTEGER, rating_key INTEGER, user_id INTEGER, user TEXT,
        ip_address TEXT, paused_counter INTEGER, player TEXT, product TEXT, product_version TEXT, machine_id TEXT, media_type TEXT, view_offset INTEGER);
      CREATE TABLE session_history_metadata (id INTEGER PRIMARY KEY, rating_key INTEGER, title TEXT, media_type TEXT, year INTEGER, duration INTEGER, live INTEGER);
      ${play(1, 1, 101, 1, name, 'movie', 1748800000, 1200)}
      ${play(2, 2, 102, 2, 'A Film Nobody Here Has', 'movie', 1748810000, 3000)}
      ${play(3, 3, 103, 1, name, 'movie', 1748820000, 600)}
      ${play(4, 4, 101, 9, 'A Song', 'track', 1748830000, 200)}`]);
    return file;
  };
  const centre = (sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  const drag = async (from, to) => {
    const [ax, ay] = await centre(from);
    await page.mouse.move(ax, ay); await page.mouse.down();
    await page.mouse.move(ax + (to[0] - ax) / 2, ay + (to[1] - ay) / 2, { steps: 6 });
    const following = await page.$$eval('.wire-layer .wire', (w) => w.length);
    await page.mouse.move(to[0], to[1], { steps: 6 }); await page.mouse.up();
    return following;
  };
  const plugged = (plex) => page.$eval(`.wire-plug[data-plex="${plex}"]`, (b) => b.getAttribute('aria-pressed') === 'true');
  await journey('Tautulli: a backup becomes a wiring board, and a Plex user is wired to a Jellyfin user by dragging, clicking or the keyboard', async () => {
    const file = tautulliFile();
    try {
      await visit(s, '/settings/import');
      const input = await until(() => page.$('#import-file-tautulli'), 'the Tautulli card');
      await input.uploadFile(file);
      await until(() => page.$('.wire-board'), 'the wiring board');
      // Where a person would be looking: the board, scrolled into the window. A pointer below the fold touches nothing.
      await page.$eval('.wire-board', (e) => e.scrollIntoView({ block: 'center' }));
      eq(await page.$$eval('.wire-plug', (bs) => bs.map((b) => b.closest('li').querySelector('.wire-name').textContent.trim())), ['Kim', 'nobody.plex', 'Robin'], 'Plex users on the left, by name');
      eq(await page.$$eval('.wire-socket', (bs) => bs.length), Number(sql('select count(*) from users where removed = 0')), 'a socket for every Jellyfin user');
      eq(await page.$$eval('.wire-layer .wire', (w) => w.length), 0, 'every wire starts unplugged');
      eq(await page.$eval('.wire-import', (b) => b.disabled), true, 'nothing to import before a wire');
      assert(!(await page.content()).includes('QA-PLEX-TOKEN'), 'a Plex token reached the page');

      // Robin's wire, dragged to the user: it follows the pointer, and snaps in.
      const user = `.wire-socket[data-jf="${process.env.USER_ID}"]`;
      eq(await drag('.wire-plug[data-plex="101"]', await centre(user)), 1, 'a wire follows the pointer while it is dragged');
      await until(() => plugged(101), 'Robin to be connected');
      eq(await page.$$eval('.wire-layer .wire', (w) => w.length), 1);
      assert(/1 of 3/.test(await page.$eval('.wire-summary', (e) => e.textContent)), await page.$eval('.wire-summary', (e) => e.textContent));
      eq(await page.$eval('.wire-import', (b) => b.disabled), false);

      // Kim, by keyboard, into the same person: Enter picks the plug, the arrows walk the sockets, Enter plugs it in.
      await page.focus('.wire-plug[data-plex="102"]');
      await page.keyboard.press('Enter');
      await until(() => page.evaluate(() => document.activeElement?.classList.contains('wire-socket')), 'the keyboard to be taken to the sockets');
      for (let i = 0; i < 30 && !(await page.evaluate((id) => document.activeElement.dataset.jf === id, process.env.USER_ID)); i++) await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await until(() => plugged(102), 'Kim to be connected by keyboard');
      eq(await page.$$eval('.wire-layer .wire', (w) => w.length), 2, 'two wires into one socket');

      // Pulled out into nothing, a wire comes unplugged; clicking the plug and then a socket puts it back.
      await page.$eval('.wire-board', (e) => e.scrollIntoView({ block: 'center' }));
      const board = await page.$eval('.wire-board', (e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, Math.min(innerHeight - 4, r.bottom + 40)]; });
      await drag('.wire-plug[data-plex="101"]', board);
      await until(async () => !(await plugged(101)), 'Robin to come unplugged');
      await page.click('.wire-plug[data-plex="101"]');
      await page.click(user);
      await until(() => plugged(101), 'Robin to be connected by two clicks');

      await page.click('.wire-import');
      await until(() => page.$eval('#import-tautulli', (c) => /Import finished/.test(c.textContent)).catch(() => false), 'the import to finish', 30000);
      eq(sql("select count(*) from playbacks where source = 'tautulli'"), '2', 'Robin’s film and Kim’s; nobody.plex had no wire, the song is music');
      eq(fs.readdirSync(process.env.QA_DATA).filter((f) => /tautulli/i.test(f)), [], 'the upload is gone');
    } finally {
      execFileSync('sqlite3', [process.env.QA_DB, "DELETE FROM playbacks WHERE source = 'tautulli'"]);
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
    }
  });
  // A drag ends with a click of its own, which is not a pick. The board let that pass by taking no click until a timer of 0 ms
  // had fired, which a browser busy drawing held back for 16 ms: an Enter 15 ms after the drag was ignored (2026-12-17).
  await journey('Tautulli: a plug picked right after a drag is picked, however late the browser’s timers are', async () => {
    const file = tautulliFile(), own = await open(process.env.ADMIN_TOKEN, 1440, 900), { page: p } = own;
    try {
      await p.evaluateOnNewDocument(() => { const real = window.setTimeout; window.setTimeout = (f, ms, ...rest) => real(f, ms || 1500, ...rest); });
      await visit(own, '/settings/import');
      await (await until(() => p.$('#import-file-tautulli'), 'the Tautulli card')).uploadFile(file);
      await (await until(() => p.$('.wire-board'), 'the wiring board')).evaluate((e) => e.scrollIntoView({ block: 'center' }));
      const at = (sel) => p.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
      const state = () => p.evaluate(() => [...document.querySelectorAll('.wire-plug')].map((b) => [b.dataset.plex, b.getAttribute('aria-pressed') === 'true', b.classList.contains('is-picking')].join(' ')).join(', '));
      await p.mouse.move(...await at('.wire-plug[data-plex="101"]')); await p.mouse.down(); await p.mouse.move(...await at(`.wire-socket[data-jf="${process.env.USER_ID}"]`), { steps: 6 }); await p.mouse.up();
      await until(async () => /101 true/.test(await state()), 'Robin to be connected');
      eq(await state(), '102 false false, 103 false false, 101 true false', 'the click a drag ends with picks nothing');
      await p.focus('.wire-plug[data-plex="102"]'); await p.keyboard.press('Enter');
      await until(() => p.evaluate(() => document.activeElement?.classList.contains('wire-socket')), 'the keyboard to be taken to the sockets', 700);
      eq(own.problems, []);
    } finally { await call('/api/import/tautulli', { method: 'DELETE' }); await own.close(); fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
  });
  // Opening the section asks what the server holds. Under load that answer came after the upload it knew nothing of: "no
  // board", and the one being wired was gone under the hands of whoever was wiring it (2026-12-17, two checks in a full run).
  await journey('Tautulli: an answer asked for before the upload and here after it does not take the board away', async () => {
    const file = tautulliFile(), own = await open(process.env.ADMIN_TOKEN, 1440, 900), { page: p } = own;
    await call('/api/import/tautulli', { method: 'DELETE' });
    const before = await call('/api/import/tautulli'); eq(before.json.board ?? null, null, 'nothing is held yet');
    let handed = 0;
    try {
      await p.setRequestInterception(true);
      p.on('request', async (r) => {
        if (handed || r.method() !== 'GET' || !r.url().endsWith('/api/import/tautulli')) return r.continue();
        handed = 1;
        await until(() => p.$('.wire-board'), 'the wiring board').catch(() => {}); await wait(150);
        await r.respond({ status: 200, contentType: 'application/json', body: before.text }); handed = 2;
      });
      await p.goto(`${BASE}/settings/import`, { waitUntil: 'domcontentloaded' });
      await (await until(() => p.$('#import-file-tautulli'), 'the Tautulli card')).uploadFile(file);
      await until(() => handed === 2, 'the late answer'); await wait(600);
      assert(await p.$('.wire-board'), 'the board went with an answer older than it');
      await p.click('.wire-reset'); await until(() => p.$('#import-tautulli .dropzone'), 'the drop zone to come back'); await wait(600);
      assert(await p.$('#import-tautulli .dropzone'), 'a board put away came back');
      eq(own.problems, []);
    } finally { await call('/api/import/tautulli', { method: 'DELETE' }); await own.close(); fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
  });
  await journey('Tautulli: a board can be put away, and the card offers an upload again', async () => {
    const file = tautulliFile();
    try {
      await visit(s, '/settings/import');
      await (await until(() => page.$('#import-file-tautulli'), 'the Tautulli card')).uploadFile(file);
      await until(() => page.$('.wire-board'), 'the wiring board');
      await page.click('.wire-reset');
      await until(async () => !(await page.$('.wire-board')) && !!(await page.$('#import-tautulli .dropzone')), 'the drop zone to come back');
      await visit(s, '/settings/import');
      await until(() => page.$('#import-tautulli .dropzone'), 'no board waiting after a fresh visit');
    } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
  });
  await journey('Settings → Unlinked media lists what an import could not match, says where it came from, and links it from a picker', async () => {
    const write = (q) => execFileSync('sqlite3', [process.env.QA_DB, q], { encoding: 'utf8' }).trim();
    const name = sql(`select name from items where id = '${movie}'`), lost = madeUp('qa-locate-1');
    write(`INSERT INTO playbacks(source, source_id, user_id, user_name, item_id, item_name, item_type, started_at, ended_at, duration_s)
      VALUES ('jellystat', 'jellystat:qa-locate-1', '${process.env.USER_ID}', 'sam', '${lost}', '${(name + ' - The Extended Edition').replace(/'/g, "''")}', 'Movie', 1700000000, 1700003600, 3600)`);
    try {
      // The Import page says something did not match, and where to link it.
      await visit(s, '/settings/import');
      const pointer = await until(() => page.$('#import-unlinked:not([hidden]) a[href="/settings/unlinked"]'), 'Import to point at what did not match');
      await pointer.click();
      await until(() => new URL(page.url()).pathname === '/settings/unlinked', 'the link to open Unlinked media');
      const nav = await until(() => page.$('.fui-sections__nav a[href="/settings/unlinked"]'), 'Unlinked media in the Settings list');
      assert(/Unlinked media/.test(await nav.evaluate((a) => a.textContent)), 'the section is listed under another name');
      const row = await until(() => page.$(`[data-missing="${lost}"]`), 'the unmatched title on its page');
      const text = await row.evaluate((r) => r.textContent);
      assert(text.includes(name), 'the row does not say where it probably is');
      assert(/Jellystat/.test(text), `the row does not say where it came from: ${text}`);
      await row.evaluate((r) => r.scrollIntoView({ block: 'center' }));
      await (await row.$('.locate-btn')).click();
      const first = await until(() => page.$('.locate-pick .locate-opt'), 'the picker’s suggestions');
      eq(await first.evaluate((b) => b.dataset.id), movie, 'the likeliest title first');
      // Something else can be searched for…
      await page.type('.locate-pick input[type=search]', 'zzzz no such title');
      await until(async () => (await page.$$('.locate-pick .locate-opt')).length === 0 && (await page.$('.locate-pick .locate-none')), 'a search that finds nothing to say so');
      await page.$eval('.locate-pick input[type=search]', (i) => { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); });
      await until(() => page.$(`.locate-pick .locate-opt[data-id="${movie}"]`), 'the suggestions to come back');
      // …and choosing one moves the play and takes the title off the list.
      await page.click(`.locate-pick .locate-opt[data-id="${movie}"]`);
      await until(async () => !(await page.$(`[data-missing="${lost}"]`)), 'the title to leave the list');
      eq(sql("select item_id from playbacks where source_id = 'jellystat:qa-locate-1'"), movie);
      // With nothing left to link, the page says so, and Import points nowhere.
      if (sql("select count(*) from playbacks p where p.item_type in ('Movie','Video','Episode') and not exists (select 1 from items i where i.id = p.item_id and i.removed = 0)") === '0') {
        await until(() => page.$('#unlinked .fui-empty, #unlinked .locate-done'), 'the page to say everything is linked');
        await visit(s, '/settings/import');
        await page.waitForSelector('#import-tautulli');
        await until(() => page.$('#import-unlinked[hidden]'), 'Import to stop pointing at an empty list');
      }
    } finally { write(`DELETE FROM playbacks WHERE source_id = 'jellystat:qa-locate-1'; DELETE FROM located WHERE from_id IN ('${lost}', 'qa-locate-1')`); }
  });
  await journey('notifications: "On your watchlist: now available" is offered to a destination of one’s own only, and ticked by nobody but its owner', async () => {
    await visit(s, '/settings/notifications');
    await page.evaluate(() => [...document.querySelectorAll('main button')].find((b) => /^Add a? ?destination/i.test(b.textContent.trim())).click());
    await until(() => page.$('.notify-events input'), 'the list of what to send');
    // The kind as it stands in the list: not there, or offered, and ticked or not.
    const kind = () => page.evaluate(() => { const box = document.querySelector('#notify-ev-watchlist_available'); return box && box.closest('label').getClientRects().length ? (box.checked ? 'ticked' : 'offered') : 'not offered'; });
    const scope = async (who, want, why) => { await page.click(`#notify-scope-${who}`); await until(async () => await kind() === want, want, 2000).catch(() => {}); eq(await kind(), want, why); };
    await scope('me', 'offered', 'to a destination of one’s own: offered, and not ticked by itself');
    await scope('server', 'not offered', 'to a destination of the server’s, which is never sent it');
    await scope('me', 'offered', 'one’s own again');
    // Ticked by its owner, it stays theirs: not offered, and not ticked, where the destination becomes the server's.
    await page.click('#notify-ev-watchlist_available'); await until(async () => await kind() === 'ticked', 'the tick');
    await scope('server', 'not offered', 'ticked, and then a destination of the server’s');
  });
  await journey('watchlist: a server without watchlists shows no tab and no button', async () => {
    const old = await open(process.env.ADMIN_TOKEN, 1440, 900);
    try {
      // An older finstats: /auth/me says nothing about watchlists, and the endpoints are not there.
      await old.page.setRequestInterception(true);
      old.page.on('request', async (r) => {
        const u = new URL(r.url());
        if (u.pathname.startsWith('/api/me/watchlist')) return r.respond({ status: 404, contentType: 'application/json', body: '{"error":"Endpoint not found"}' });
        if (u.pathname === '/api/auth/me') {
          const res = await fetch(r.url(), { headers: { Cookie: `finstats_session=${process.env.ADMIN_TOKEN}` } }); const me = await res.json();
          if (me.user && me.user.features) delete me.user.features.watchlist;
          return r.respond({ status: res.status, contentType: 'application/json', body: JSON.stringify(me) });
        }
        return r.continue();
      });
      await visit(old, `/users/${ADMIN}`);
      eq(await old.page.$$eval('.entity-tabs a', (a) => a.map((x) => x.textContent.trim())), ['Overview', 'Timeline']);
      await visit(old, `/items/${movie}?days=0`);
      eq(await old.page.$$eval('.wl-toggle', (b) => b.filter((x) => x.getClientRects().length).length), 0, 'a button that leads nowhere');
    } finally { await old.close(); }
  });
  // Every check above arrives signed in with a cookie it was handed, so the sign-in form had never been sent from a page.
  const pressText = (p, scope, text) => p.evaluate((sel, t) => {
    const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.trim() === t && x.getClientRects().length);
    if (!b) throw new Error(`no "${t}" in ${sel}`);
    b.click();
  }, scope, text);
  const signIn = async (p, password) => {
    await p.waitForSelector('#username');
    for (const [sel, v] of [['#username', 'maria'], ['#password', password]]) { await p.$eval(sel, (e) => { e.value = ''; }); await p.type(sel, v); }
    await p.click('form button[type=submit]');
  };
  await journey('signing in: a wrong password is said so, the right one goes where it was sent, and never off the site', async () => {
    const anon = await open('qa-not-a-session', 1440, 900);
    try {
      await anon.page.goto(`${BASE}/login?next=${encodeURIComponent('/libraries')}`, { waitUntil: 'networkidle2' });
      await signIn(anon.page, 'not-the-password');
      await until(() => anon.page.evaluate(() => document.body.innerText.includes('Wrong username or password.')), 'the wrong password to be named');
      eq(await anon.page.evaluate(() => document.activeElement && document.activeElement.id), 'password', 'the cursor did not go back to the password');
      await signIn(anon.page, 'qa-correct-horse');
      await until(async () => (await anon.page.evaluate(() => location.pathname)) === '/libraries', 'the page it was sent to after signing in');
    } finally { await anon.close(); }
    // Wherever `next` points, the page signed into is finstats' own.
    for (const next of ['//evil.example/x', '/\\evil.example', 'https://evil.example/', '/%2F%2Fevil.example', 'javascript:alert(1)', '/.//evil.example', '/welcome?next=/.//evil.example']) {
      const a = await open('qa-not-a-session', 1440, 900);
      try {
        await a.page.goto(`${BASE}/login?next=${encodeURIComponent(next)}`, { waitUntil: 'networkidle2' });
        await signIn(a.page, 'qa-correct-horse');
        await until(async () => !(await a.page.$('#password')), `signing in with next=${next}`);
        eq(await a.page.evaluate(() => location.origin), new URL(BASE).origin, `next=${next} took the page off the site`);
      } finally { await a.close(); }
    }
  });
  // 2.5.0: a code approved in Jellyfin instead of a password. `quickJf` is the pretend Jellyfin's panel.
  const quickJf = async (path = '', params = {}) => (await fetch(`http://127.0.0.1:${process.env.QA_JF_PORT || 8192}/qa/quick${path}?${new URLSearchParams(params)}`)).json();
  const quickCode = (p) => p.evaluate(() => { const e = document.querySelector('.quick-box:not(.is-over) .quick-code'); return e && e.textContent; });
  const quickSaid = (p) => p.evaluate(() => { const e = document.querySelector('.quick-said'); return e && e.textContent; });
  const quickOpen = async (layout, width, height) => {
    const a = await open('qa-not-a-session', width, height);
    await a.page.evaluateOnNewDocument((l) => { try { localStorage.setItem('finstats.layout', l); } catch { /* none */ } }, layout);
    if (width < 500) await a.page.setViewport({ width, height, isMobile: true, hasTouch: true });
    await a.page.goto(`${BASE}/login?next=${encodeURIComponent('/libraries')}`, { waitUntil: 'networkidle2' });
    return a;
  };
  const quickStart = async (a) => {
    await until(() => a.page.evaluate(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Use Quick Connect' && b.offsetParent)), 'the button that asks for a code');
    await pressText(a.page, '.auth-card button', 'Use Quick Connect');
    return until(() => quickCode(a.page), 'the code');
  };
  for (const [layout, width, height] of [['finstats', 1440, 900], ['simple', 1440, 900], ['finstats', 390, 800], ['simple', 390, 800]]) {
    await journey(`signing in with a code (${layout}, ${width} px): shown large, approved in Jellyfin, and on to where it was sent`, async () => {
      const a = await quickOpen(layout, width, height);
      try {
        const code = await quickStart(a);
        assert((await quickJf()).codes.some((c) => c.Code === code), `${code} is not a code Jellyfin gave`);
        const seen = await a.page.evaluate(() => {
          const e = document.querySelector('.quick-code'), card = document.querySelector('.auth-card').getBoundingClientRect(), box = e.getBoundingClientRect(), copy = document.querySelector('.fui-copy__button').getBoundingClientRect();
          return { size: parseFloat(getComputedStyle(e).fontSize), inside: box.left >= card.left && box.right <= card.right, clear: copy.top >= box.bottom, focused: document.activeElement === e,
            label: e.getAttribute('aria-label'), said: document.querySelector('.quick-said').getAttribute('role'), password: !!document.querySelector('#password'), overflow: document.documentElement.scrollWidth > innerWidth };
        });
        eq(seen, { size: 36, inside: true, clear: true, focused: true, label: `Your code: ${[...code].join(' ')}`, said: 'status', password: false, overflow: false });
        assert(/Waiting for approval/.test(await quickSaid(a.page)), await quickSaid(a.page));
        // What became of the copy is said beside the code, never over it.
        await a.page.click('.fui-copy__button');
        await until(() => a.page.evaluate(() => {
          const note = document.querySelector('.fui-copy__note'), n = note.getBoundingClientRect(), c = document.querySelector('.quick-code').getBoundingClientRect(), b = document.querySelector('.quick-box').getBoundingClientRect();
          return note.textContent && n.top >= c.bottom && n.bottom <= b.bottom && n.left >= b.left && n.right <= b.right;
        }), 'the copy to be told of, clear of the code', 1500);
        await quickJf('/approve', { code, name: 'maria' });
        await until(() => a.page.evaluate(() => location.pathname === '/libraries'), 'the page it was sent to');
        eq(await a.page.evaluate(async () => (await (await fetch('/api/auth/me')).json()).user.name), 'maria');
        eq(await a.page.evaluate(() => document.cookie), await a.page.evaluate(() => document.cookie.replace(/finstats_(quick|session)[^;]*/g, '')), 'a page can read the cookies');
        eq(a.problems.filter((x) => x !== '401 /api/auth/me'), [], 'beside the page asking who it is, before anybody is');
      } finally { await a.close(); }
    });
  }
  await journey('signing in with a code: one that ran out says so and gives way to a new one, and the password is a press away', async () => {
    const a = await quickOpen('finstats', 390, 800);
    try {
      const first = await quickStart(a);
      await quickJf('/age', { ms: 10 * 60_000 });
      await until(async () => (await quickSaid(a.page)) === 'This code no longer works.', 'the code to be over');
      await until(() => a.page.evaluate(() => document.activeElement.textContent === 'Get a new code'), 'the way on to have the focus');
      await pressText(a.page, '.auth-card button', 'Get a new code');
      const second = await until(() => quickCode(a.page), 'another code');
      assert(second !== first, 'the same code again');
      // FinStats out of reach for a moment does not end a code that is still good.
      await a.page.setOfflineMode(true);
      await until(async () => /Can’t reach Jellyfin/.test(await quickSaid(a.page)), 'the page to say it cannot ask');
      eq(await quickCode(a.page), second, 'the code went with it');
      await a.page.setOfflineMode(false);
      await until(async () => /Waiting for approval/.test(await quickSaid(a.page)), 'the page to be asking again');
      // Back to the password: nothing is asked about the code any more, and it is given up on the server.
      const ends = a.page.waitForResponse((r) => r.request().method() === 'DELETE' && r.url().includes('/api/auth/quick-connect/'));
      await pressText(a.page, '.auth-card button', 'Use your password instead');
      eq((await ends).status(), 200);
      eq(await a.page.evaluate(() => [!!document.querySelector('#password'), document.activeElement.textContent]), [true, 'Use Quick Connect']);
      let asked = 0;
      a.page.on('request', (r) => { if (r.url().includes('/api/auth/quick-connect')) asked++; });
      await wait(2600);
      eq(asked, 0, 'still asking about a code nobody waits for');
      await signIn(a.page, 'qa-correct-horse');
      await until(() => a.page.evaluate(() => location.pathname === '/libraries'), 'the password still signing in');
    } finally { await a.close(); }
  });
  await journey('signing in with a code: switched off in Jellyfin, the sign-in page says nothing of it', async () => {
    const a = await quickOpen('finstats', 1440, 900);
    try {
      // Switched off while the button is there: the press says so and the button goes.
      await until(() => a.page.evaluate(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Use Quick Connect' && b.offsetParent)), 'the button');
      await quickJf('', { on: 0 });
      await pressText(a.page, '.auth-card button', 'Use Quick Connect');
      await until(() => a.page.evaluate(() => /switched off in Jellyfin/.test(document.body.innerText)), 'the page to say it is off');
      const buttons = () => a.page.evaluate(() => [...document.querySelectorAll('.auth-card button')].filter((b) => b.offsetParent).map((b) => b.textContent));
      eq(await buttons(), ['Sign in']);
      for (const layout of ['finstats', 'simple']) {
        const b = await quickOpen(layout, 1440, 900);
        try { eq(await b.page.evaluate(() => [...document.querySelectorAll('.auth-card button')].filter((x) => x.offsetParent).map((x) => x.textContent)), ['Sign in'], layout); }
        finally { await b.close(); }
      }
    } finally { await quickJf('', { on: 1 }); await a.close(); }
  });
  await journey('notifications: a destination is added, tested, edited and removed from the page, which says how each went', async () => {
    const SINK = process.env.SINK_BASE;
    const arrivedAt = async (p) => (await (await fetch(`${SINK}/qa/seen`)).json()).seen.filter((m) => m.path === p).length;
    await fetch(`${SINK}/qa/seen`, { method: 'DELETE' });
    // Whatever a run that failed half way left behind is not this run's destination.
    const admin = { Cookie: `finstats_session=${process.env.ADMIN_TOKEN}`, Origin: BASE };
    for (const t of (await (await fetch(`${BASE}/api/notifications`, { headers: admin })).json()).targets.filter((x) => /^QA (from the page|renamed)$/.test(x.name)))
      await fetch(`${BASE}/api/notifications/targets/${t.id}`, { method: 'DELETE', headers: admin });
    await visit(s, '/settings/notifications');
    await pressText(page, 'main button', 'Add a destination');
    await page.waitForSelector('#notify-kind');
    await page.select('#notify-kind', 'webhook');
    await page.type('#notify-name', 'QA from the page');
    await page.type('#notify-url', `${SINK}/hook-page`);
    if (await page.$('#notify-scope-server')) await page.click('#notify-scope-server');
    await pressText(page, 'main button', 'Add destination');
    const row = () => page.evaluate(() => [...document.querySelectorAll('.conn-row')].map((r) => r.innerText).find((t) => t.includes('QA from the page') || t.includes('QA renamed')) || '');
    await until(async () => (await row()).includes('Nothing sent yet'), 'the new destination, not yet sent anything');
    assert(!(await row()).includes('/hook-page'), 'the whole address is shown, not only its host');
    // Test: the page says it went, and it did.
    await page.evaluate(() => [...document.querySelectorAll('.conn-row')].find((r) => r.innerText.includes('QA from the page')).querySelector('button').click());
    await until(async () => (await row()).includes('Test message sent.'), 'the test to be reported');
    eq(await arrivedAt('/hook-page'), 1, 'the test did not arrive');
    assert((await row()).includes('Took the last message'), `the row does not say it was taken: ${await row()}`);
    // Edit the name only: the address the page never had is kept.
    await page.evaluate(() => [...[...document.querySelectorAll('.conn-row')].find((r) => r.innerText.includes('QA from the page')).querySelectorAll('button')].find((b) => b.textContent.trim() === 'Edit').click());
    await page.waitForSelector('#notify-name');
    eq(await page.$eval('#notify-name', (e) => e.value), 'QA from the page');
    await page.$eval('#notify-name', (e) => { e.value = ''; }); await page.type('#notify-name', 'QA renamed');
    await page.$eval('#notify-name', (e) => e.closest('form').querySelector('button[type="submit"]').click());   // the form's own Save, not the one for finstats' address
    await until(async () => (await row()).includes('QA renamed'), 'the new name');
    await page.evaluate(() => [...document.querySelectorAll('.conn-row')].find((r) => r.innerText.includes('QA renamed')).querySelector('button').click());
    await until(async () => (await arrivedAt('/hook-page')) === 2, 'a test after the edit to reach the same address');
    // Remove, after saying so.
    await page.evaluate(() => [...[...document.querySelectorAll('.conn-row')].find((r) => r.innerText.includes('QA renamed')).querySelectorAll('button')].find((b) => b.textContent.trim() === 'Remove…').click());
    await until(async () => (await row()).includes('Remove this destination?'), 'the question before removing');
    await page.evaluate(() => [...[...document.querySelectorAll('.conn-row')].find((r) => r.innerText.includes('QA renamed')).querySelectorAll('button')].find((b) => b.textContent.trim() === 'Remove').click());
    await until(async () => (await row()) === '', 'the destination to be gone');
    const left = await (await fetch(`${BASE}/api/notifications`, { headers: { Cookie: `finstats_session=${process.env.ADMIN_TOKEN}` } })).json();
    eq(left.targets.filter((t) => /QA (from the page|renamed)/.test(t.name)).length, 0, 'the page said it was removed and it was not');
  });
  await journey('security: an alert is resolved through its dialog with a note, and can be reopened', async () => {
    await visit(s, '/security?days=0');
    await page.waitForSelector('.alert-row');
    const first = await page.evaluate(() => { const r = [...document.querySelectorAll('.alert-row:not(.is-resolved)')][0]; return r ? r.innerText : null; });
    assert(first, 'no open alert to resolve');
    await page.evaluate(() => [...document.querySelectorAll('.alert-row:not(.is-resolved) button')].find((b) => b.textContent.trim() === 'Resolve…').click());
    await page.waitForSelector('#alert-note');
    execFileSync('sqlite3', [process.env.QA_DB, "UPDATE security_alerts SET note = NULL WHERE note = 'QA: on holiday'"]);   // a half-finished run's
    await page.type('#alert-note', 'QA: on holiday');
    await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Resolve').click());
    await until(async () => !(await page.$('[role="dialog"] #alert-note')), 'the dialog to close');
    const id = sql("select id from security_alerts where note = 'QA: on holiday' order by resolved_at desc limit 1");
    assert(id, 'the note was not kept with the alert');
    assert(sql(`select resolved_at from security_alerts where id = ${id}`), 'the alert is not resolved');
    // Reopened from the Resolved list.
    await visit(s, '/security?days=0&alerts=resolved');
    // The resolved alert says who resolved it and why, and is reopened from its own row.
    await until(async () => page.evaluate(() => [...document.querySelectorAll('.alert-row.is-resolved')].some((r) => r.innerText.includes(': QA: on holiday'))), 'the note on the resolved alert');
    await page.evaluate(() => [...[...document.querySelectorAll('.alert-row.is-resolved')].find((r) => r.innerText.includes('QA: on holiday')).querySelectorAll('button')].find((b) => b.textContent.trim() === 'Reopen').click());
    await until(async () => (sql(`select ifnull(resolved_at, 'open') from security_alerts where id = ${id}`)) === 'open', 'the alert to be open again');
  });
  await journey('show progress: a season is marked seen by hand, counted at once, and the marks can be taken back', async () => {
    await visit(s, `/users/${ADMIN}?days=0`);
    await page.waitForSelector('.show-row .show-head');
    // A show with something left to see in a season of it.
    const opened = await page.evaluate(() => {
      for (const head of document.querySelectorAll('.show-row .show-head')) { head.click(); return head.closest('.show-row').querySelector('.show-name').textContent.trim(); }
      return null;
    });
    assert(opened, 'no show to open');
    const mark = await until(() => page.evaluate(() => [...document.querySelectorAll('.show-row.is-open button')].some((b) => /Mark (season|the whole show) as seen/.test(b.textContent))), 'a button to mark episodes seen', 5000).catch(() => false);
    if (!mark) return 'every episode of the first show is seen already: nothing to mark';
    const before = Number(sql(`select count(*) from manual_seen where user_id = '${ADMIN}'`));
    await page.evaluate(() => [...document.querySelectorAll('.show-row.is-open button')].find((b) => /Mark (season|the whole show) as seen/.test(b.textContent)).click());
    await until(async () => Number(sql(`select count(*) from manual_seen where user_id = '${ADMIN}'`)) > before, 'the marks to be saved');
    await until(() => page.evaluate(() => [...document.querySelectorAll('.show-row button')].some((b) => b.textContent.trim() === 'Undo my marks')), 'Undo my marks to be offered');
    await page.evaluate(() => [...document.querySelectorAll('.show-row button')].find((b) => b.textContent.trim() === 'Undo my marks').click());
    await until(async () => Number(sql(`select count(*) from manual_seen where user_id = '${ADMIN}'`)) === before, 'the marks to be taken back');
  });
  await journey('backups: one is deleted after saying it can be undone, comes back from the toast, and from Recently deleted', async () => {
    const LOG = []; const t0 = Date.now(); const onResp = (r) => { if (/\/api\/backups/.test(r.url())) LOG.push(`${Date.now() - t0} ${r.request().method()} ${r.url().split('/api/')[1]} ${r.status()}`); }; page.on('response', onResp);
    await visit(s, '/settings/backups');
    const count = () => page.$$eval('table.backups:not(.backups-deleted) tbody tr', (r) => r.length).catch(() => 0);
    const had = await count();
    await pressText(page, 'main button', 'Back up now');
    await until(async () => (await count()) === had + 1, 'the new backup in the list', 20000);
    const name = await page.$eval('table.backups:not(.backups-deleted) tbody tr', (r) => r.querySelector('a[download]').getAttribute('href').split('/').pop());
    const there = () => fs.existsSync(path.join(process.env.QA_DATA, 'backups', decodeURIComponent(name)));
    const trashed = () => (fs.existsSync(path.join(process.env.QA_DATA, 'backups', 'deleted')) ? fs.readdirSync(path.join(process.env.QA_DATA, 'backups', 'deleted')) : []).some((f) => f.startsWith(decodeURIComponent(name) + '.'));
    const remove = async () => {
      // Its own row's button: the list redraws a moment after the file moves, and the first row may still be another backup.
      const del = (n) => { const r = [...document.querySelectorAll('table.backups:not(.backups-deleted) tbody tr')].find((x) => x.querySelector(`a[download][href$="${n}"]`)); return r && r.querySelector('button[aria-label^="Delete the backup"]:not([disabled])'); };
      const mine = `(${del})(${JSON.stringify(name)})`;
      await until(() => page.evaluate(`!!${mine}`), 'the backup\'s delete button');
      await page.evaluate(`${mine}.click()`);
      await until(() => page.evaluate(() => document.querySelector('table.backups').innerText.includes('It can be undone for 30 days')), 'the question, saying it can be undone');
      assert(there(), 'the backup went before it was confirmed');
      // The confirmation is drawn after the press: wait for it rather than assume it is already there (under the full gate's
      // load it once was not, and the find came back empty).
      await until(() => page.evaluate(() => [...document.querySelectorAll('table.backups button')].some((b) => b.textContent.trim() === 'Delete')), 'the Delete confirmation');
      await page.evaluate(() => [...document.querySelectorAll('table.backups button')].find((b) => b.textContent.trim() === 'Delete').click());
      await until(async () => !there() && trashed(), 'the backup to move to the trash').catch((e) => {
        const d = path.join(process.env.QA_DATA, 'backups');
        throw new Error(`${e.message}: LOG=${LOG.join(' | ')} :: ${decodeURIComponent(name)} there=${there()} trashed=${trashed()} files=${fs.readdirSync(d)} trash=${fs.existsSync(path.join(d, 'deleted')) ? fs.readdirSync(path.join(d, 'deleted')) : '-'}`);
      });
    };
    await remove();
    // The toast takes it straight back.
    await until(() => page.evaluate(() => [...document.querySelectorAll('.fui-toast button')].some((b) => b.textContent.trim() === 'Undo')), 'the undo toast');
    await page.evaluate(() => [...document.querySelectorAll('.fui-toast button')].find((b) => b.textContent.trim() === 'Undo').click());
    await until(async () => there() && !trashed(), 'the undo to bring the backup back');
    // Deleted again, it waits under Recently deleted, saying when it goes, and Restore brings it back from there.
    await remove();
    await until(() => page.evaluate(() => { const t = document.querySelector('#backups-deleted'); return t && /removed for good/i.test(t.innerText); }), 'the Recently deleted list');
    await page.evaluate(() => [...document.querySelectorAll('#backups-deleted button')].find((b) => b.textContent.trim() === 'Restore').click());
    await until(async () => there() && !trashed(), 'Restore to bring the backup back');
    await until(() => page.evaluate((n) => ![...document.querySelectorAll('#backups-deleted time')].some((t) => t.title === n), decodeURIComponent(name)), 'the backup to leave Recently deleted');
    await fetch(`${BASE}/api/backups/${name}`, { method: 'PUT', headers: { Cookie: `finstats_session=${process.env.ADMIN_TOKEN}`, Origin: BASE, 'Content-Type': 'application/json' }, body: '{"deleted":true}' });
  });
  await journey('library health: a library planted with one of each problem gets one finding of each kind, each said in its own sentence', async () => {
    // The generated library only ever produced dubs and unidentified titles, so six of the eight rules had never run from
    // the database to the page. One show and four films, each problem planted once:
    //   season 1: episodes 1, 2, 3, 6 and 7; 4 and 5 missing, and 7 is SD in a 1080p season
    //   season 2: all 720p H.264 where the rest of the show is 1080p HEVC; season 3: one episode at 0.3 Mbps
    //   films: two 1080p copies of one, and a 4K and a 1080p version of another
    const put = (q) => execFileSync('sqlite3', [process.env.QA_DB, q], { encoding: 'utf8' });
    const lib = (name) => `(select id from libraries where name = '${name}')`;
    const row = (id, type, name, library, series, season, n, w, h, codec, bitrate, ids) => `('${madeUp(`qa-h-${id}`)}', '${type}', '${name}', ${lib(library)}, ${series ? `'${madeUp('qa-h-show')}'` : 'NULL'}, ${series ? `'QA Health Show'` : 'NULL'}, ${season ?? 'NULL'}, ${n ?? 'NULL'}, 2020, ${w ? `'/media/qa/${id}.mkv'` : 'NULL'}, ${w ? 1_000_000_000 : 'NULL'}, 1500, ${bitrate ?? 'NULL'}, ${w ?? 'NULL'}, ${h ?? 'NULL'}, ${codec ? `'${codec}'` : 'NULL'}, ${w ? "'SDR'" : 'NULL'}, '${JSON.stringify(ids)}', 0, 0)`;
    const ep = (s, n, w = 1920, h = 1080, codec = 'hevc', bitrate = 3_000_000) => row(`s${s}e${n}`, 'Episode', `Episode ${n}`, 'Shows', true, s, n, w, h, codec, bitrate, {});
    const rows = [
      row('show', 'Series', 'QA Health Show', 'Shows', false, null, null, null, null, null, null, { Tvdb: '990100' }),
      ...[1, 2, 3, 6].map((n) => ep(1, n)), ep(1, 7, 720, 480),
      ...[1, 2, 3, 4].map((n) => ep(2, n, 1280, 720, 'h264', 2_000_000)),
      ...[1, 2, 3].map((n) => ep(3, n)), ep(3, 4, 1920, 1080, 'hevc', 300_000),
      row('copy-a', 'Movie', 'QA Copy Film', 'Movies', false, null, null, 1920, 1080, 'hevc', 4_000_000, { Tmdb: '990201' }),
      row('copy-b', 'Movie', 'QA Copy Film', 'Movies', false, null, null, 1920, 1080, 'hevc', 4_000_000, { Tmdb: '990201' }),
      row('ver-a', 'Movie', 'QA Version Film', 'Movies', false, null, null, 3840, 2160, 'hevc', 20_000_000, { Tmdb: '990202' }),
      row('ver-b', 'Movie', 'QA Version Film', 'Movies', false, null, null, 1920, 1080, 'hevc', 4_000_000, { Tmdb: '990202' }),
    ];
    put(`DELETE FROM items WHERE id LIKE '${madeUp('qa-h-')}%'; INSERT INTO items(id, type, name, library_id, series_id, series_name, parent_index_number, index_number, production_year, path, size_bytes, runtime_s, bitrate, width, height, video_codec, video_range, provider_ids, removed, updated_at) VALUES ${rows.join(', ')};`);
    const admin = { Cookie: `finstats_session=${process.env.ADMIN_TOKEN}`, Origin: BASE };
    eq((await fetch(`${BASE}/api/tasks/sync_changes/run`, { method: 'POST', headers: admin })).status, 202);
    await until(async () => { const t = (await (await fetch(`${BASE}/api/tasks`, { headers: admin })).json()).tasks.find((x) => x.id === 'sync_changes'); return t && t.state !== 'running' && t.finished_at; }, 'library health to be worked out again', 30000);
    const want = {
      gap: 'Season 1: episodes 4 and 5 are missing between 3 and 6',
      episode_drift: 'S01E07 is SD, the rest of season 1 1080p',
      season_drift: 'Season 2 is 720p, the rest 1080p',
      thin: 'Season 3: 1 of 4 episodes at 0.30 Mbps, 1080p HEVC; files like them are usually over 0.80 Mbps',   // a season's thin episodes are one finding
      copies: '2 copies in 1080p',
      versions: 'Kept in 4K and 1080p',
    };
    const said = {};
    for (const [kind, sentence] of Object.entries(want)) {
      const api = await (await fetch(`${BASE}/api/library/health/findings?kind=${kind}`, { headers: admin })).json();
      const ours = api.items.filter((f) => /QA (Health Show|Copy Film|Version Film)/.test(f.title));
      eq(ours.length, 1, `${kind}: ${ours.length} findings for what was planted once (${api.items.map((f) => f.title)})`);
      await visit(s, `/server/health?kind=${kind}`);
      const text = await until(() => page.evaluate(() => document.querySelector('main').innerText), `the ${kind} page`);
      said[kind] = text.includes(sentence);
      assert(said[kind], `${kind}: the page does not say "${sentence}": ${text.split('\n').filter((l) => /QA|Season|S0|copies|Kept|Mbps/.test(l)).slice(0, 6).join(' | ')}`);
    }
    put(`DELETE FROM items WHERE id LIKE '${madeUp('qa-h-')}%'`);
    return Object.keys(said).join(', ');
  });
  const put = (q) => execFileSync('sqlite3', [process.env.QA_DB, q], { encoding: 'utf8' });
  await journey('a play is deleted from its details after saying it can be undone, and comes back from the toast and from Recently deleted', async () => {
    const now = Math.floor(Date.now() / 1000);
    put(`DELETE FROM playbacks WHERE item_name = 'QA Deletable Film'; INSERT INTO playbacks(source, user_id, user_name, item_id, item_name, item_type, started_at, ended_at, duration_s, active)
      VALUES ('live', '${ADMIN}', 'alex', '${madeUp('qa-del-film')}', 'QA Deletable Film', 'Movie', ${now - 7200}, ${now - 3600}, 3600, 0)`);
    const state = () => sql("select ifnull(deleted_at, 'here') from playbacks where item_name = 'QA Deletable Film'");
    const listed = () => page.evaluate(() => [...document.querySelectorAll('main table tbody tr')].some((r) => r.innerText.includes('QA Deletable Film')));
    const remove = async () => {
      await visit(s, `/activity?days=0&q=${encodeURIComponent('QA Deletable Film')}`);
      await until(listed, 'the play in the list');
      await page.evaluate(() => [...document.querySelectorAll('main table tbody tr')].find((r) => r.innerText.includes('QA Deletable Film')).click());
      await page.waitForSelector('[role="dialog"] .play-modal');
      await until(() => page.evaluate(() => [...document.querySelectorAll('.play-modal button')].some((b) => b.textContent.trim() === 'Delete this play')), 'the delete button');
      await page.evaluate(() => [...document.querySelectorAll('.play-modal button')].find((b) => b.textContent.trim() === 'Delete this play').click());
      await until(() => page.evaluate(() => document.querySelector('.play-modal').innerText.includes('It can be undone for 30 days')), 'the question, saying it can be undone');
      eq(state(), 'here', 'the play went before it was confirmed');
      const onIt = () => page.evaluate(() => document.activeElement && document.activeElement.textContent.trim());
      await until(async () => await onIt() === 'Delete play', 'the focus', 1000).catch(() => {});
      eq(await onIt(), 'Delete play', 'the focus is not on what would delete it');
      await page.evaluate(() => [...document.querySelectorAll('.play-modal button')].find((b) => b.textContent.trim() === 'Delete play').click());
      await until(async () => !(await page.$('[role="dialog"] .play-modal')), 'the dialog to close');
      await until(async () => !(await listed()), 'the play to leave the list');
      assert(state() !== 'here', 'the list says it is gone and the history still has it');
    };
    await remove();
    // The toast's Undo puts it straight back.
    await until(() => page.evaluate(() => [...document.querySelectorAll('.fui-toast button')].some((b) => b.textContent.trim() === 'Undo')), 'the undo toast');
    await page.evaluate(() => [...document.querySelectorAll('.fui-toast button')].find((b) => b.textContent.trim() === 'Undo').click());
    await until(async () => state() === 'here' && (await listed()), 'the undo to bring the play back into the list');
    // Deleted again: under Recently deleted, saying when it goes, and Restore brings it back.
    await remove();
    await until(() => page.evaluate(() => [...document.querySelectorAll('main a.trash-link')].some((a) => /Recently deleted \(\d+\)/.test(a.textContent))), 'the link to Recently deleted');
    await page.evaluate(() => document.querySelector('main a.trash-link').click());
    await until(() => page.evaluate(() => { const r = [...document.querySelectorAll('main table.trash tbody tr')].find((x) => x.innerText.includes('QA Deletable Film')); return r && r.querySelector('button'); }), 'the play in Recently deleted');
    eq(new URL(page.url()).searchParams.get('deleted'), '1', 'Recently deleted is not in the address');
    await page.evaluate(() => [...document.querySelectorAll('main table.trash tbody tr')].find((x) => x.innerText.includes('QA Deletable Film')).querySelector('button').click());
    await until(() => state() === 'here', 'Restore to bring the play back');
    put("DELETE FROM playbacks WHERE item_name = 'QA Deletable Film'");
  });
  await journey('a number setting that is not a number, or is out of range, is refused where it was typed; a good one is saved', async () => {
    await visit(s, '/settings/collection');
    const field = await until(() => page.evaluate(() => { const i = document.querySelector('main input[id^="f-"]'); return i && i.id; }), 'a number setting');
    const key = field.slice(2), before = await page.$eval(`#${field}`, (i) => i.value);
    const submit = () => page.$eval(`#${field}`, (i) => i.closest('form').querySelector('button[type="submit"]').click());
    const say = () => page.$eval(`#${field}`, (i) => i.closest('form').innerText);
    await page.$eval(`#${field}`, (i) => { i.value = 'lots'; }); await submit();
    await until(async () => /Enter a whole number between/.test(await say()), 'a word for a number to be refused');
    eq(await page.$eval(`#${field}`, (i) => [i.getAttribute('aria-invalid'), document.activeElement === i]), ['true', true], 'the refused field is not marked and focused');
    await page.$eval(`#${field}`, (i) => { i.value = '99999999'; }); await submit();
    await until(async () => /Must be between/.test(await say()), 'a number out of range to be refused');
    const saved = (await (await fetch(`${BASE}/api/settings`, { headers: { Cookie: `finstats_session=${process.env.ADMIN_TOKEN}` } })).json())[key];
    eq(String(saved), before, 'a refused value was saved');
    await page.$eval(`#${field}`, (i) => { i.value = String(Number(i.defaultValue || '0') + 1); });
    const want = await page.$eval(`#${field}`, (i) => i.value); await submit();
    await until(async () => /Saved/.test(await say()), 'the save to be confirmed');
    eq(String((await (await fetch(`${BASE}/api/settings`, { headers: { Cookie: `finstats_session=${process.env.ADMIN_TOKEN}` } })).json())[key]), want, 'not saved');
    await page.$eval(`#${field}`, (i, v) => { i.value = v; }, before); await submit();
    await until(async () => String((await (await fetch(`${BASE}/api/settings`, { headers: { Cookie: `finstats_session=${process.env.ADMIN_TOKEN}` } })).json())[key]) === before, 'the setting back as it was');
  });
  await journey('home network: addresses typed in are saved as the list, and the lookup asks the service and shows what it learned', async () => {
    await visit(s, '/settings/network');
    const area = await until(() => page.$('main textarea'), 'the home addresses');
    await area.evaluate((t) => { t.value = ''; });
    await area.type('192.0.2.10, 192.0.2.11;192.0.2.12');
    await area.evaluate((t) => t.closest('form').querySelector('button[type="submit"]').click());
    const admin = { Cookie: `finstats_session=${process.env.ADMIN_TOKEN}` };
    await until(async () => JSON.stringify((await (await fetch(`${BASE}/api/settings`, { headers: admin })).json()).home_addresses) === '["192.0.2.10","192.0.2.11","192.0.2.12"]', 'the three addresses, however they were separated');
    // Not an address: refused where it was typed. A save draws the section again, so this starts from a fresh page.
    await visit(s, '/settings/network');
    await page.$eval('main textarea', (t) => { t.value = 'not-an-address'; t.closest('form').querySelector('button[type="submit"]').click(); });
    await until(() => page.$eval('main textarea', (t) => t.getAttribute('aria-invalid') === 'true' && t.closest('form').innerText.includes('Couldn’t save')), 'a non-address to be refused');
    await page.$eval('main textarea', (t) => { t.value = ''; t.closest('form').querySelector('button[type="submit"]').click(); });
    await until(async () => (await (await fetch(`${BASE}/api/settings`, { headers: admin })).json()).home_addresses.length === 0, 'the list emptied again');
    // The lookup, switched on, asked from the page: the pretend service answers 198.51.100.200.
    await fetch(`${BASE}/api/settings`, { method: 'PUT', headers: { ...admin, Origin: BASE, 'Content-Type': 'application/json' }, body: JSON.stringify({ public_ip_lookup: true }) });
    try {
      await visit(s, '/settings/network');
      await until(() => page.evaluate(() => [...document.querySelectorAll('main button')].some((b) => /Look (it )?up/i.test(b.textContent))), 'the lookup button');
      await page.evaluate(() => [...document.querySelectorAll('main button')].find((b) => /Look (it )?up/i.test(b.textContent)).click());
      await until(() => page.evaluate(() => document.querySelector('main').innerText.includes('198.51.100.200')), 'the learned address on the page');
    } finally {
      await fetch(`${BASE}/api/settings`, { method: 'PUT', headers: { ...admin, Origin: BASE, 'Content-Type': 'application/json' }, body: JSON.stringify({ public_ip_lookup: false }) });
      put("DELETE FROM home_addresses WHERE ip = '198.51.100.200'");
    }
  });
  await journey('tasks: Run starts a job from the list, a trigger with an impossible time limit is refused, and a schedule goes back to its defaults', async () => {
    await visit(s, '/settings/tasks');
    const admin = { Cookie: `finstats_session=${process.env.ADMIN_TOKEN}` };
    const finished = async () => ((await (await fetch(`${BASE}/api/tasks`, { headers: admin })).json()).tasks.find((t) => t.id === 'sync_server') || {}).finished_at || 0;
    const was = await finished();
    await page.click('button.task-run[aria-label="Run Server details"]');
    await until(async () => (await finished()) > was, 'the job Run started to finish', 20000);
    eq(new URL(page.url()).pathname, '/settings/tasks', 'Run also opened the job, which the row is a link to');
    await visit(s, '/settings/tasks/backup');
    await pressText(page, 'main button', 'Add trigger');
    const limit = await until(() => page.$('[role="dialog"] input[id*="limit"], [role="dialog"] input[name*="limit"]'), 'the time limit field', 4000).catch(() => null);
    if (limit) {
      await limit.type('500');
      await page.evaluate(() => document.querySelector('[role="dialog"] form button[type="submit"]').click());
      await until(() => page.evaluate(() => document.querySelector('[role="dialog"]').innerText.includes('A time limit is between')), 'an impossible limit to be refused');
    }
    await page.keyboard.press('Escape');
    // A changed schedule, then back to the defaults from the page.
    await fetch(`${BASE}/api/tasks/backup/triggers`, { method: 'PUT', headers: { ...admin, Origin: BASE, 'Content-Type': 'application/json' }, body: JSON.stringify({ triggers: [] }) });
    await visit(s, '/settings/tasks/backup');
    await pressText(page, 'main button', 'Back to the defaults');
    await until(async () => !(await (await fetch(`${BASE}/api/tasks`, { headers: admin })).json()).tasks.find((t) => t.id === 'backup').custom, 'the schedule back to its defaults');
    return limit ? 'run, limit refused, reset' : 'run, reset (this job takes no time limit)';
  });
  await journey('connections: one is edited with its kind fixed and its address kept, and tested from the form', async () => {
    await visit(s, '/settings/connections');
    await until(() => page.evaluate(() => [...document.querySelectorAll('main button')].some((b) => b.textContent.trim() === 'Edit')), 'a connection to edit');
    await page.evaluate(() => [...document.querySelectorAll('main button')].find((b) => b.textContent.trim() === 'Edit').click());
    const form = await until(() => page.evaluateHandle(() => [...document.querySelectorAll('main form')].find((f) => f.querySelector('select'))), 'the edit form');
    eq(await form.evaluate((f) => f.querySelector('select').disabled), true, 'a connection can change its kind');
    assert(await form.evaluate((f) => [...f.querySelectorAll('input')].some((i) => /^http/.test(i.value))), 'the address is not filled in');
    await form.evaluate((f) => [...f.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Test connection').click());
    await until(() => form.evaluate((f) => /Connected to/.test(f.innerText)), 'the test to say it connected', 10000);
  });
  await journey('security: an impossible journey is drawn on the map as a route, and the plain wheel says how to zoom', async () => {
    await visit(s, '/security?days=0&alerts=all');
    const travel = await until(() => page.evaluate(() => [...document.querySelectorAll('.alert-row')].some((r) => /→/.test(r.querySelector('.alert-text')?.textContent || '') && r.querySelector('button'))), 'an impossible-travel alert', 6000).catch(() => false);
    if (travel) {
      await page.evaluate(() => [...[...document.querySelectorAll('.alert-row')].find((r) => /→/.test(r.querySelector('.alert-text')?.textContent || '')).querySelectorAll('button')].find((b) => b.textContent.trim() === 'Show on map').click());
      await until(() => page.$('.wm-route'), 'the route between the two places');
    }
    const frame = await page.$('.wm-frame');
    const box = await frame.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel({ deltaY: 120 });
    await until(() => page.evaluate(() => { const h = document.querySelector('.wm-hint'); return h && !h.hidden && /Ctrl/.test(h.textContent); }), 'the hint to say Ctrl zooms');
    return travel ? 'route drawn, hint shown' : 'hint shown (no travel alert in this instance)';
  });
  await journey('import: a file that is not a backup is taken, read, and said to have failed, with the reason', async () => {
    await visit(s, '/settings/import');
    const input = await until(() => page.$('main input[type="file"][accept*="jsonl"]'), 'the Jellystat file picker');
    const file = path.join(os.tmpdir(), `qa-not-a-backup-${process.pid}.jsonl`);
    fs.writeFileSync(file, 'hello, this is not a backup\n');
    try {
      await input.uploadFile(file);
      await until(() => page.evaluate(() => document.querySelector('main').innerText.includes('The import failed')), 'the failure to be said', 20000);
      assert(!/panicked|src\//.test(await page.evaluate(() => document.querySelector('main').innerText)), 'the failure shows something from inside finstats');
    } finally { fs.rmSync(file, { force: true }); }
  });
  await journey('server: with nothing fetched the page offers to fetch, and then shows the disks and plugins Jellyfin reported', async () => {
    // The pretend Jellyfin had no disks and no plugins until /qa/server, so neither card had ever been drawn.
    const JFB = `http://127.0.0.1:${process.env.QA_JF_PORT}`;
    execFileSync('sqlite3', [process.env.QA_DB, "DELETE FROM settings WHERE key = 'server_info'"]);
    await fetch(`${JFB}/qa/server?on=1`);
    try {
      await visit(s, '/server');
      await until(() => page.evaluate(() => document.querySelector('main').innerText.includes('No server details yet')), 'the prompt to fetch');
      await pressText(page, 'main button', 'Fetch server details');
      await until(() => page.$('main .storage-row'), 'the disks, once fetched', 15000);
      const disks = await page.$$eval('main .storage-row', (rows) => rows.map((r) => ({ text: r.innerText, warn: !!r.querySelector('.fui-badge--warning, .fui-badge--critical'), meter: r.querySelector('[role="progressbar"]')?.getAttribute('aria-label') })));
      const of = (label) => disks.find((d) => d.text.startsWith(label));
      assert(of('Films') && of('Shows') && of('Program data') && of('Cache'), `the disks: ${disks.map((d) => d.text.split('\n')[0])}`);
      assert(of('Films').text.includes('Library') && !of('Cache').text.includes('Library'), 'a library volume is not marked as one');
      assert(of('Shows').warn, 'a volume 88 % full gives no warning');
      assert(!of('Program data').warn && /% used/.test(of('Program data').text), 'a volume 3 % full is warned about, or says no share');
      assert(!disks.some((d) => d.text.includes('/mnt/share/shows')), 'a folder of -1 bytes is drawn as a disk');
      assert(disks.every((d) => d.meter), 'a disk meter has no label for a screen reader');
      // The plugins: each with its version, and the one switched off said to be.
      await visit(s, '/server/plugins');
      const plugins = await until(() => page.$$eval('main table tbody tr', (r) => r.map((x) => x.innerText.replace(/\s+/g, ' ').trim())), 'the plugins');
      assert(plugins.some((p) => /^Open Subtitles 20\.0\.0\.0 Active/.test(p)), `Open Subtitles: ${plugins}`);
      assert(plugins.some((p) => /^Trakt 25\.0\.0\.0 Disabled/.test(p)), `Trakt: ${plugins}`);
    } finally { await fetch(`${JFB}/qa/server?on=0`); }
  });
  await journey('server → Capacity: the busiest moments, each disk at its pace, and a busy scan set aside and brought back', async () => {
    const JFB = `http://127.0.0.1:${process.env.QA_JF_PORT}`;
    await fetch(`${JFB}/qa/server?on=1`); await fetch(`${JFB}/qa/scan-busy?on=1`);
    try {
      eq((await call('/api/tasks/sync_server/run', { method: 'POST' })).status, 202);
      const t = await waitForTask('sync_server'); eq(t.state, 'ok', t.error);
      await visit(s, '/server/capacity');
      const text = () => page.evaluate(() => document.querySelector('main').innerText);
      await until(async () => (await text()).includes('Busiest moments'), 'the busiest moments');
      const busiest = await page.$$eval('#capacity-busiest tbody tr', (r) => r.length);
      assert(busiest >= 1 && busiest <= 5, `${busiest} busiest moments listed`);
      const said = await text();
      assert(/\/media\/films/.test(said) && /free/i.test(said), 'the Films disk and its free space are not shown');
      assert(/about \d+ years of space/.test(said) && !/about \d{2,} months/.test(said), `a long runway is told in months: ${said.match(/about [^.]*left/)}`);
      assert(!/handle \d+|can take \d+|capable of/i.test(said), 'the page claims what the server could do');
      assert(said.includes('library scan'), 'the busy scan is not shown');
      await pressText(page, 'main button', 'Dismiss…');
      await until(() => page.$('.fui-modal form, dialog form'), 'the dismiss dialog');
      await page.type('#health-note', 'a big library, on purpose');
      await pressText(page, 'form button', 'Dismiss');
      await until(async () => (await text()).includes('a big library, on purpose'), 'the finding set aside with its note');
      await pressText(page, 'main button', 'Bring back');
      await until(async () => !(await text()).includes('a big library, on purpose'), 'the finding brought back');
    } finally { await fetch(`${JFB}/qa/scan-busy?on=0`); await fetch(`${JFB}/qa/server?on=0`); }
  });
  await journey('recap: the rhythm chapter follows its tab, its bars read with the keys, and the year of days is walked with the arrows', async () => {
    const tip = () => page.evaluate(() => { const t = document.querySelector('.fui-tooltip'); return t && !t.hidden ? t.innerText.trim() : ''; });
    await visit(s, '/recap?year=2025');
    await page.waitForSelector('.rc-bars[tabindex="0"]');
    // Hours, then Months: the headline says what the tab shows.
    const chapter = await page.evaluateHandle(() => document.querySelector('.rc-bars[tabindex="0"]').closest('section, .rc-chapter, article') || document.body);
    const pick = (label) => chapter.evaluate((c, l) => [...c.querySelectorAll('[role="radio"], button')].find((b) => b.textContent.trim() === l).click(), label);
    const headline = () => chapter.evaluate((c) => c.querySelector('.rc-title').textContent);
    await pick('Hours');
    await until(async () => /prime time/.test(await headline()), 'the Hours headline');
    await pick('Months');
    await until(async () => /was the big one/.test(await headline()), 'the Months headline');
    // The bars: one tab stop, the arrows walk them with the tooltip a pointer gets.
    await page.evaluate(() => document.querySelector('.rc-bars[tabindex="0"]').scrollIntoView({ block: 'center' })); await wait(150);
    await page.evaluate(() => document.querySelector('.rc-bars[tabindex="0"]').focus());
    await page.keyboard.press('ArrowRight');
    const month = await until(tip, 'a month from the keyboard', 3000);
    await page.keyboard.press('ArrowRight');
    const next = await until(async () => { const t = await tip(); return t && t !== month ? t : ''; }, 'the next month', 3000);
    assert(next.split('\n')[0] !== month.split('\n')[0], `the arrow did not move: ${month} → ${next}`);
    // The year of days: focus lands on a day that was watched, the arrows move a day or a week, Escape lets go.
    const grid = '[tabindex="0"]:has(.rc-heat-cell)';
    await page.evaluate((g) => document.querySelector(g).scrollIntoView({ block: 'center' }), grid); await wait(150);
    await page.evaluate((g) => document.querySelector(g).focus(), grid);
    const day = await until(tip, 'a day from focusing the year', 3000);
    assert(/\d/.test(day), `the day's tooltip has no date in it: ${day}`);
    await page.keyboard.press('ArrowDown');
    const below = await until(async () => { const t = await tip(); return t && t !== day ? t : ''; }, 'the day below', 3000);
    await page.keyboard.press('ArrowRight');
    await until(async () => { const t = await tip(); return t && t !== below ? t : ''; }, 'the same day a week on', 3000);
    await page.keyboard.press('Escape');
    eq(await tip(), '', 'Escape left the day up');
  });
  await journey('every chart reads with the keyboard and with the pointer, and every chart card as a table', async () => {
    // A chart's numbers are its tooltip, and the arrow keys are how somebody without a mouse reads one: neither had ever
    // been driven. Nor had the table each chart card offers in its place, or the genres as a radar.
    const tip = () => page.evaluate(() => { const t = document.querySelector('.fui-tooltip'); return t && !t.hidden ? t.innerText.trim() : ''; });
    const curve = sql("select id from items where name = 'Northern Static' and type = 'Movie'");
    const read = [];
    for (const route of ['/?days=30', '/playback?days=0', `/items/${curve}?days=0`, '/libraries', '/pipeline?days=30', `/users/${ADMIN}?days=0`]) {
      await visit(s, route);
      const n = await page.$$eval('main .chart[tabindex="0"]', (c) => c.length);
      for (let i = 0; i < n; i++) {
        await page.evaluate((k) => document.querySelectorAll('main .chart[tabindex="0"]')[k].scrollIntoView({ block: 'center' }), i);
        await wait(150);
        const label = await page.evaluate((k) => { const c = document.querySelectorAll('main .chart[tabindex="0"]')[k]; c.focus(); return c.getAttribute('aria-label') || c.className; }, i);
        await page.keyboard.press('ArrowRight');
        const first = await until(tip, `${route}: a tooltip from the keyboard on "${label}"`, 3000);
        await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowLeft');
        assert(await tip(), `${route}: the arrows lost the tooltip on "${label}"`);
        await page.keyboard.press('Escape');
        // …and the pointer, over the middle of it.
        const box = await page.evaluate((k) => { const r = document.querySelectorAll('main .chart[tabindex="0"]')[k].getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, i);
        await page.mouse.move(box[0], box[1]); await page.mouse.move(box[0] + 3, box[1]);
        const hovered = await until(tip, `${route}: a tooltip under the pointer on "${label}"`, 3000).catch(() => '');
        read.push(`${route} ${label.slice(0, 30)}: ${first.split('\n')[0]}${hovered ? '' : ' (no hover tip: nothing under the middle)'}`);
        await page.mouse.move(2, 2);
      }
      // Every chart card's other half: the same numbers as a table, and back.
      const cards = await page.$$eval('main .chart-card button[aria-pressed]', (b) => b.length);
      for (let i = 0; i < cards; i++) {
        await page.evaluate((k) => document.querySelectorAll('main .chart-card button[aria-pressed]')[k].click(), i);
        const rows = await until(() => page.evaluate((k) => { const c = document.querySelectorAll('main .chart-card')[k]; return c && c.querySelector('button[aria-pressed="true"]') ? c.querySelectorAll('table tr').length : 0; }, i), `${route}: chart card ${i + 1} as a table`, 3000);
        assert(rows > 1, `${route}: chart card ${i + 1} became a table without rows`);
        await page.evaluate((k) => document.querySelectorAll('main .chart-card button[aria-pressed]')[k].click(), i);
      }
    }
    assert(read.length >= 5, `only ${read.length} charts were read: ${read.join(' | ')}`);
    // The genres as a radar, read around with the arrows.
    await visit(s, `/users/${ADMIN}?days=0`);
    await page.evaluate(() => [...document.querySelectorAll('main [role="radiogroup"] button, main [role="radiogroup"] [role="radio"]')].find((b) => b.textContent.trim() === 'Radar').click());
    await page.waitForSelector('main .chart.radar');
    await page.evaluate(() => document.querySelector('main .chart.radar').scrollIntoView({ block: 'center' }));
    await wait(150);   // a scroll hides the tooltip, by design: let this one land before asking for it
    await page.evaluate(() => document.querySelector('main .chart.radar').focus());
    await page.keyboard.press('ArrowRight');
    const genre = await until(tip, 'a genre from the radar', 3000);
    await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
    assert((await tip()) && (await tip()) !== '', 'the radar lost its tooltip going round');
    await page.keyboard.press('Escape');
    eq(await tip(), '', 'Escape left the radar tooltip up');
    await page.evaluate(() => [...document.querySelectorAll('main [role="radiogroup"] button, main [role="radiogroup"] [role="radio"]')].find((b) => b.textContent.trim() === 'List').click());
    return `${read.length} charts read; radar: ${genre.split('\n')[0]}`;
  });
  await journey('audit log: a filter by kind and words narrows the list and is kept in the address', async () => {
    await visit(s, '/server/audit');
    await page.waitForSelector('main table');
    const rows = () => page.$$eval('main table tbody tr', (r) => r.map((x) => x.innerText));
    const all = await rows();
    assert(all.length > 1, 'the audit log has too little in it to filter');
    await page.goto(`${BASE}/server/audit?kind=backup_made`, { waitUntil: 'networkidle2' });
    await until(async () => { const r = await rows(); return r.length > 0 && r.every((t) => /backup/i.test(t)); }, 'only backups to be listed');
    eq(await page.evaluate(() => new URL(location.href).searchParams.get('kind')), 'backup_made');
  });
  await s.close();
}

// Light mode: the device decides until somebody picks, a button in the sidebar cycles Device →
// Light → Dark, and the choice is this browser's (localStorage), there before the first paint.
// Light is the washi-paper palette (cream, ink, vermilion); dark stays Obsidian's.
if (mine(3)) {
section('Light mode');
  const THEME_KEY = 'finstats.theme';
  const bg = (page) => page.evaluate(() => { const m = getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g).map(Number); return (m[0] * 299 + m[1] * 587 + m[2] * 114) / 1000; });
  // What a sighted reader would call unreadable: text and the surface it actually sits on, WCAG
  // contrast under 3. A dark literal left in the stylesheet reads fine in the dark and vanishes here.
  const unreadable = (page) => page.evaluate(() => {
    const rgba = (c) => { const m = c.match(/[\d.]+/g); if (!m) return null; const k = c.startsWith('color(') ? 255 : 1; return { r: m[0] * k, g: m[1] * k, b: m[2] * k, a: m[3] == null ? 1 : +m[3] }; };   // color-mix() computes to color(srgb 0–1 …)
    const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const surface = (el) => {
      for (let e = el; e; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (cs.backgroundImage !== 'none' || e.tagName === 'IMG' || e.matches('.fui-poster, .fui-avatar, .rc-person, .item-backdrop')) return null;   // on a picture: not ours to judge
        const c = rgba(cs.backgroundColor);
        if (c && c.a > 0.5) return c;
      }
      return rgba(getComputedStyle(document.body).backgroundColor);
    };
    const out = [];
    for (const el of document.querySelectorAll('body *')) {
      if (!el.getClientRects().length || el.closest('svg, .sr-only, [aria-hidden="true"], [hidden]')) continue;
      if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || +cs.opacity === 0) continue;
      const fg = rgba(cs.color), back = surface(el);
      if (!fg || !back) continue;
      const [a, b] = [lum(fg), lum(back)].sort((x, y) => y - x);
      const ratio = (a + 0.05) / (b + 0.05);
      if (ratio < 3) out.push(`${ratio.toFixed(2)}: <${el.tagName.toLowerCase()} class="${el.className}"> “${el.textContent.trim().slice(0, 30)}” ${cs.color} on rgb(${back.r}, ${back.g}, ${back.b})`);
    }
    return [...new Set(out)];
  });

  // Light is washi paper with a vermilion seal; the Obsidian violet (the accent, series 1, its washes
  // and heat ramps, the first light theme's lavenders) must not survive anywhere in it.
  const VIOLETS = ['8a5cf5', 'a68af9', '9085e9', 'b49dfb', '6a3fd9', '5b45c9', '6a5fb0', '8067e0', 'b9a5fc', '1b1531', 'e5dffb', '4a3a8c', 'ddd6f8', 'a596e0',
    'e2dcfb', 'c8bcf5', 'a894ee', '8a70e2', '6d50d2', '4f35ad', 'ddd5fa', 'b3a2f0', 'cfc6f7', '3a3552'];
  const violet = (page) => page.evaluate((hexes) => {
    const want = new Set(hexes.map((x) => [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16)).join(',')));
    const out = new Set();
    for (const el of document.querySelectorAll('body, body *')) {
      if (!el.getClientRects().length) continue;
      const cs = getComputedStyle(el);
      for (const prop of ['color', 'backgroundColor', 'borderTopColor', 'borderLeftColor', 'fill', 'stroke', 'boxShadow', 'outlineColor', 'backgroundImage']) {
        for (const m of (cs[prop] || '').matchAll(/rgba?\((\d+), (\d+), (\d+)/g)) {
          const key = `${m[1]},${m[2]},${m[3]}`;
          if (want.has(key)) out.add(`${prop} rgb(${key}) on <${el.tagName.toLowerCase()} class="${el.getAttribute('class') || ''}">`);
        }
      }
    }
    return [...out];
  }, VIOLETS);

  await check('a primary button under the pointer stays the seal’s colour in light, and stays violet in the dark', async () => {
    // 2.2.0: the hover was a literal, #7a4ce6 (the dark theme's violet), in both themes, so the vermilion seal turned violet by day.
    for (const [scheme, want] of [['light', 'rgb(154, 47, 29)'], ['dark', 'rgb(122, 76, 230)']]) {
      const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
      try {
        await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
        await visit(s, '/settings/keys'); await page.waitForSelector('.fui-button--primary', { timeout: 8000 });
        await page.hover('.fui-button--primary');
        await wait(250);
        eq(await page.$eval('.fui-button--primary', (b) => getComputedStyle(b).backgroundColor), want, `${scheme}: the hovered primary button`);
      } finally { await s.close(); }
    }
  });
  await check('the logo inside a page is the bare mark from its own file, the one for the theme, its name set in Inter', async () => {
    // 2.3.0, the owner's words: "only do tile none on pages. Github readme's and such i would prefer with tile: rounded.
    // But like sidebar i would love tile: none", and then "make actual svg and png logos not just pure js". The rounded
    // tile stays in logo.svg (README, favicon); a page shows mark-light.svg or mark-dark.svg, whichever fits the theme.
    for (const scheme of ['light', 'dark']) {
      for (const [width, where, name] of [[1440, '.fui-desktop-nav__brand', '.fui-desktop-nav__name'], [390, '.topbar .brand', '.topbar .brand-name']]) {
        const s = await open(process.env.ADMIN_TOKEN, width, 900); const { page } = s;
        try {
          await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
          await visit(s, '/');
          const got = await page.$eval(where, async (b, nameSel) => {
            const shown = [...b.querySelectorAll('.brand-logo img')].filter((i) => i.getClientRects().length);
            const file = shown.length === 1 ? await (await fetch(shown[0].src)).text() : '';
            return { shown: shown.map((i) => new URL(i.src).pathname), loaded: shown.every((i) => i.complete && i.naturalWidth > 0),
              tile: /width="64"/.test(file), font: getComputedStyle(document.querySelector(nameSel)).fontFamily };
          }, name);
          eq(got.shown.join(' '), `/assets/mark-${scheme}.svg`, `${scheme} at ${width}: the mark shown`);
          assert(got.loaded, `${scheme} at ${width}: the mark did not load`);
          assert(!got.tile, `${scheme} at ${width}: the mark sits on a tile`);
          assert(/^"?Inter Variable"?,/.test(got.font), `${scheme} at ${width}: the name is set in ${got.font}`);
        } finally { await s.close(); }
      }
    }
  });
  await check('light is washi paper: a cream ground, ink text, the vermilion seal on the page one is on, and the browser bar in paper', async () => {
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
      await visit(s, '/');
      const got = await page.evaluate(() => ({
        ground: getComputedStyle(document.body).backgroundColor, ink: getComputedStyle(document.body).color,
        seal: getComputedStyle(document.querySelector('.fui-desktop-nav__link.is-current .icon')).color,
        bar: [...document.querySelectorAll('meta[name="theme-color"]')].filter((m) => matchMedia(m.media || 'all').matches).map((m) => m.content.toUpperCase()),
      }));
      eq(got.ground, 'rgb(239, 233, 220)', 'the page ground is --paper');
      eq(got.ink, 'rgb(36, 33, 28)', 'the text is --c-ink');
      eq(got.seal, 'rgb(154, 47, 29)', 'the page one is on is marked in shu');
      eq(got.bar, ['#EFE9DC'], 'the browser bar is --paper');
    } finally { await s.close(); }
  });

  await check('with nothing chosen, the page follows the device: light on a light device, dark on a dark one', async () => {
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900);
    try {
      await s.page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
      await visit(s, '/');
      assert(await bg(s.page) > 200, `a light device got a background of brightness ${await bg(s.page)}`);
      await s.page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
      assert(await bg(s.page) < 60, `a dark device got a background of brightness ${await bg(s.page)}`);
    } finally { await s.close(); }
  });

  await check('the theme is a slider with three stops, Light · Device · Dark, by click, drag or key, and the choice is kept across a reload', async () => {
    // 2.0.5: the owner asked for an Apple-style fui-toggle with three positions and a moving icon in its knob, where the
    // cycling button was. Device sits in the middle: it is the one that is neither.
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
      await visit(s, '/');
      const sw = '.fui-desktop-nav__foot .fui-theme-switch';
      const read = () => page.$eval(sw, (e) => {
        const k = e.querySelector('.fui-theme-switch__knob').getBoundingClientRect(), t = e.getBoundingClientRect();
        return { role: e.getAttribute('role'), now: e.getAttribute('aria-valuenow'), text: e.getAttribute('aria-valuetext'), icon: e.querySelector('.fui-theme-switch__knob').dataset.icon,
                 at: Math.round(((k.x + k.width / 2 - t.x) / t.width) * 3 - 0.5) };   // 0, 1 or 2: which third the knob sits in
      });
      const stored = () => page.evaluate((k) => localStorage.getItem(k), THEME_KEY);
      const settle = () => wait(450);
      let r = await read();
      eq([r.role, r.now, r.text, r.icon, r.at], ['slider', '1', 'Device', 'monitor', 1], 'starts on Device, in the middle');
      eq(await stored(), null, 'nothing stored before a choice');
      // A click on the right-hand third: Dark.
      const box = await page.$eval(sw, (e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
      await page.mouse.click(box.x + box.w * 0.85, box.y + box.h / 2); await settle();
      r = await read(); eq([r.now, r.text, r.icon, r.at], ['2', 'Dark', 'moon', 2], 'a click on the right is Dark');
      eq(await stored(), 'dark');
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
      assert(await bg(page) < 60, 'Dark on a light device is dark');
      // The icon in the knob moves when it changes.
      await page.keyboard.press('Tab'); await page.focus(sw);
      await page.keyboard.press('ArrowLeft');
      const moving = await page.$eval(sw + ' .fui-theme-switch__knob svg', (e) => e.getAnimations().length);
      assert(moving > 0, 'the icon in the knob did not move');
      await settle();
      r = await read(); eq([r.text, r.icon, r.at], ['Device', 'monitor', 1], 'ArrowLeft steps to Device');
      eq(await stored(), null, 'Device is the absence of a choice');
      assert(await bg(page) > 200, 'back on Device, a light device is light again');
      await page.keyboard.press('ArrowLeft'); await settle();
      r = await read(); eq([r.text, r.icon, r.at], ['Light', 'sun', 0], 'and on to Light');
      eq(await stored(), 'light');
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
      assert(await bg(page) > 200, 'Light on a dark device is light');
      await page.reload({ waitUntil: 'networkidle2' });
      assert(await bg(page) > 200, 'Light survives a reload');
      r = await read(); eq([r.text, r.at], ['Light', 0], 'the fui-toggle opens where it was left');
      const early = await page.evaluate(async (u) => { const x = await fetch(u); return x.text(); }, BASE + '/');
      assert(/<script src="\/assets\/js\/theme\.js"><\/script>/.test(early), 'index.html applies the choice in <head> before the first paint');
      // Dragged from Light all the way across: Dark.
      const b2 = await page.$eval(sw, (e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
      await page.mouse.move(b2.x + b2.w * 0.17, b2.y + b2.h / 2); await page.mouse.down();
      for (let i = 1; i <= 8; i++) { await page.mouse.move(b2.x + b2.w * (0.17 + i * 0.09), b2.y + b2.h / 2); await wait(16); }
      await page.mouse.up(); await settle();
      r = await read(); eq([r.text, r.at], ['Dark', 2], 'dragged across to Dark');
      await page.keyboard.press('Home'); await settle(); r = await read(); eq(r.text, 'Light', 'Home is Light');
      await page.keyboard.press('End'); await settle(); r = await read(); eq(r.text, 'Dark', 'End is Dark');
      await page.evaluate((k) => localStorage.removeItem(k), THEME_KEY);
      // Signing out is no longer next to it.
      assert(!(await page.$('.fui-desktop-nav__foot [aria-label="Sign out"]')), 'Sign out is still in the sidebar');
    } finally { await s.close(); }
  });

  await check('a setting’s control sits on the middle of its name and help: a switch as much as a field', async () => {
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      const rows = [];
      for (const where of ['/settings/network', '/settings/security', '/settings/collection']) {
        await visit(s, where);
        await page.waitForSelector('.fui-setting-row', { timeout: 8000 });
        rows.push(...await page.$$eval('.fui-setting-row', (rs, where) => rs.filter((r) => r.getClientRects().length).map((r) => {
          const box = (e) => e.getBoundingClientRect(), text = box(r.firstElementChild), control = box(r.querySelector('.fui-setting-row__control'));
          return { middle: Math.abs((control.top + control.bottom) / 2 - (text.top + text.bottom) / 2),
            label: `${where}: ${r.firstElementChild.textContent.trim().slice(0, 30)} (${Math.round(control.height)} by ${Math.round(text.height)} px)` };
        }), where));
      }
      assert(rows.length >= 10, `${rows.length} setting rows measured`);
      for (const r of rows) assert(r.middle <= 1.5, `${r.label}: the control is ${r.middle.toFixed(1)} px off the middle of its name and help`);
    } finally { await s.close(); }
  });

  await check('an icon in anything pressable moves once on hover and stops drawn; an icon among words stays still', async () => {
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await visit(s, '/');
      const link = '.fui-desktop-nav a.fui-desktop-nav__link[href="/activity"]';
      await page.waitForSelector(`${link} svg.fui-animated-icon--hover`, { timeout: 8000 });
      const icons = await page.evaluate(() => {
        const pressable = 'a[href], button, summary, label, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"]';
        const all = [...document.querySelectorAll('svg.icon[data-icon]')];
        return { moving: all.filter((e) => e.classList.contains('fui-animated-icon')).length,
          stray: all.filter((e) => e.classList.contains('fui-animated-icon') && !e.parentElement.closest(pressable)).map((e) => e.dataset.icon),
          missed: all.filter((e) => !e.classList.contains('fui-animated-icon') && e.parentElement.closest(pressable)).map((e) => e.dataset.icon) };
      });
      assert(icons.moving >= 8, `${icons.moving} icons that move on hover`);
      eq(icons.stray, [], 'icons outside anything pressable that move');
      eq(icons.missed, [], 'icons in something pressable that stay still');
      const anims = () => page.$eval(`${link} svg`, (e) => e.getAnimations({ subtree: true }).map((a) => a.playState));
      eq(await anims(), [], 'still until pointed at');
      await page.hover(link);
      await until(async () => (await anims()).includes('running'), 'pointed at, it moves');
      await until(async () => { const a = await anims(); return a.length && a.every((x) => x === 'finished'); }, 'and stops after once, still pointed at', 6000);
      eq(await page.$eval(`${link} svg`, (e) => [...e.children].every((p) => Math.abs(parseFloat(getComputedStyle(p).strokeDashoffset)) < 1e-3)), true, 'it stops drawn');
    } finally { await s.close(); }
  });

  await check('a busy button with a refresh icon keeps the icon turning until it is done, instead of a spinner', async () => {
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900, null, { harness: true }); const { page } = s;
    try {
      await visit(s, '/');
      await page.waitForSelector('.fui-desktop-nav a.fui-desktop-nav__link svg.fui-animated-icon', { timeout: 8000 });
      await page.evaluate(async () => {
        const { h, held, Button, Icon } = await import('/assets/js/qa.js');
        const main = document.querySelector('main'), button = (id, name, words) => held(Button, { id, busy: false, children: [h(Icon, { key: name, name, size: 14 }), words] }, main);
        const refresh = button('qa-refresh', 'refresh', 'Fetch'), other = button('qa-other', 'play', 'Run');
        main.prepend(refresh.box, other.box);
        window.qaBusy = refresh.set;
        await new Promise((r) => setTimeout(r, 50));
        refresh.set({ busy: 'Fetching…' });
        other.set({ busy: 'Running…' });
      });
      const refresh = () => page.$eval('#qa-refresh', (b) => ({ text: b.textContent.trim(), icon: b.querySelector('svg.icon')?.dataset.icon || null, spinner: !!b.querySelector('.fui-spinner'),
        busy: !!b.querySelector('svg.is-busy'), turning: b.querySelector('svg.icon') ? b.querySelector('svg.icon').getAnimations({ subtree: true }).some((a) => a.playState === 'running' && /busy/.test(a.animationName)) : false }));
      await until(async () => (await refresh()).text !== 'Fetch', 'the busy words');
      let r = await refresh();
      eq([r.text, r.icon, r.spinner], ['Fetching…', 'refresh', false], 'busy: the refresh icon stays, with the busy words, and no spinner');
      await wait(3500);   // longer than a whole cycle: it does not stop on its own
      r = await refresh();
      assert(r.busy && r.turning, 'still turning while busy');
      eq(await page.$eval('#qa-other', (b) => !!b.querySelector('.fui-spinner')), true, 'any other busy button still shows the spinner');
      await page.evaluate(() => window.qaBusy({ busy: false }));
      await until(async () => { const x = await refresh(); return x.text === 'Fetch' && !x.busy; }, 'done: its words back, and the icon ends its turn', 3000);
    } finally { await s.close(); }
  });

  await check('reduced motion: the theme fui-toggle changes without moving', async () => {
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      await visit(s, '/');
      await page.focus('.fui-desktop-nav__foot .fui-theme-switch'); await page.keyboard.press('ArrowRight');
      const moving = await page.$eval('.fui-desktop-nav__foot .fui-theme-switch', (e) => e.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length);
      eq(moving, 0, 'something still animates with reduced motion asked for');
      await page.evaluate((k) => localStorage.removeItem(k), THEME_KEY);
    } finally { await s.close(); }
  });

  await check('Settings → Account says who is signed in and signs out, which ends the session', async () => {
    // A session of its own, so signing out does not end the one every other fui-field__check uses.
    const token = 'qa-signout-' + Date.now();
    const hash = createHash('sha256').update(token).digest('hex');
    const now = Math.floor(Date.now() / 1000);
    execFileSync('sqlite3', [process.env.QA_DB, `INSERT INTO sessions(token_hash, user_id, user_name, is_admin, created_at, expires_at) VALUES ('${hash}', '${ADMIN}', 'alex', 1, ${now}, ${now + 3600})`]);
    const s = await open(token, 1440, 900); const { page } = s;
    try {
      await visit(s, '/settings/account');
      const text = await page.$eval('main', (e) => e.innerText);
      assert(/alex/.test(text), `the section does not say who is signed in: ${text.slice(0, 200)}`);
      const links = await page.$$eval('.fui-sections__nav a', (as) => as.map((a) => a.getAttribute('href')));
      assert(links.includes('/settings/account'), `Account is not in the section list: ${links.join(' ')}`);
      await page.evaluate(() => [...document.querySelectorAll('main button')].find((b) => b.textContent.trim() === 'Sign out').click());
      await until(() => /\/login/.test(page.url()), 'the sign-in page');
      eq((await call('/api/auth/me', { as: null, headers: { Cookie: 'finstats_session=' + token } })).status, 401, 'the session still works after signing out');
    } finally { await s.close(); }
  });

  await check('a phone menu dragged up past its place keeps its own colour below it: the page never shows through', async () => {
    const s = await open(process.env.ADMIN_TOKEN, 390, 800); const { page } = s;
    try {
      await page.setViewport({ width: 390, height: 800, hasTouch: true, isMobile: true });
      for (const style of ['tabs', 'peek', 'address']) {
        await visit(s, '/settings/appearance');
        await until(() => page.$('#f-mobile_menu'), 'the choice of menu');
        await page.select('#f-mobile_menu', style);
        await until(() => page.$(`.fui-mobile-nav--${style}`), `the ${style} menu`);
        await (await until(() => page.$('.fui-mobile-nav__trigger'), `${style}: its button`)).click();
        await until(() => page.$('.fui-mobile-nav.is-open'), `${style}: the menu to open`);
        const grab = await page.$('.fui-sheet__grab');
        await settled(() => grab.evaluate((n) => Math.round(n.getBoundingClientRect().top)));
        const at = await grab.evaluate((n) => { const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
        await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x, 4, { steps: 8 });
        await wait(80);
        const shot = await page.screenshot({ encoding: 'base64' });
        const { gap, odd } = await page.evaluate(async (b64) => {
          const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
          const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d'); c.drawImage(bmp, 0, 0);
          const k = bmp.width / innerWidth, px = (x, y) => [...c.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3);
          const sheet = document.querySelector('.fui-mobile-nav__sheet').getBoundingClientRect().bottom;
          const bar = document.querySelector('.fui-mobile-nav--tabs .fui-mobile-nav__dock');
          const end = bar ? bar.getBoundingClientRect().top : innerHeight, own = px(5, sheet - 6), odd = [];
          for (let y = sheet - 3; y < end - 1; y += 1) for (const x of [5, 100, 195, 290, 385]) { const p = px(x, y); if (p.some((v, i) => Math.abs(v - own[i]) > 2)) odd.push(`${x},${Math.round(y)} rgb(${p}) not rgb(${own})`); }
          return { gap: end - sheet, odd };
        }, shot);
        await page.mouse.up();
        assert(gap > 10, `${style}: the sheet was not drawn up (${gap})`);
        assert(!odd.length, `${style}: ${odd.length} points below the sheet are not its colour, e.g. ${odd.slice(0, 3).join('; ')}`);
      }
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
  });

  await check('on a phone every list a page opens from a button stays on the screen, and the page never grows wider for it', async () => {
    const s = await open(process.env.ADMIN_TOKEN, 390, 800); const { page } = s;
    const found = []; let opened = 0;
    try {
      for (const width of [360, 430]) {
        await page.setViewport({ width, height: 800, hasTouch: true, isMobile: true });
        for (const route of ROUTES) {
          await visit(s, route);
          const n = await page.$$eval('main [aria-haspopup]', (bs) => bs.length);
          for (let i = 0; i < n; i++) {
            // Pressed in the page: what is measured is where the list lands, not whether the button can be reached.
            const was = await page.evaluate((i) => { const b = document.querySelectorAll('main [aria-haspopup]')[i]; if (!b || !b.getClientRects().length || b.disabled || b.getAttribute('aria-haspopup') === 'dialog') return null; b.scrollIntoView({ block: 'center', inline: 'nearest' }); b.click(); return b.getAttribute('aria-label') || b.textContent.trim(); }, i);
            if (was == null) continue;
            await wait(60);
            const off = await page.evaluate(() => {
              const wide = document.documentElement.clientWidth, out = [];
              if (document.documentElement.scrollWidth > wide) out.push(`the page is ${document.documentElement.scrollWidth} wide of ${wide}`);
              for (const p of document.querySelectorAll('.fui-combobox__pop, [role="menu"], .fui-popover')) { const r = p.getBoundingClientRect(); if (r.width && getComputedStyle(p).visibility !== 'hidden' && (r.left < 0 || r.right > wide)) out.push(`${p.className} from ${Math.round(r.left)} to ${Math.round(r.right)}`); }
              return out;
            });
            opened += 1;
            if (off.length) found.push(`${width} px, ${short(route)}, "${was}": ${off.join(', ')}`);
            await page.evaluate(() => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
          }
        }
      }
      assert(opened > 10, `only ${opened} lists were opened`);
      assert(!found.length, found.join('\n'));
    } finally { await s.close(); }
  });

  await check('on a phone every button of a backup is inside its card', async () => {
    eq((await call('/api/backups', { method: 'POST', body: {} })).status, 202, 'a backup to look at');
    const s = await open(process.env.ADMIN_TOKEN, 360, 800); const { page } = s;
    try {
      await visit(s, '/settings/backups');
      await until(() => page.$('.backups .backup-actions'), 'a backup in the list');
      const off = await page.$$eval('.backups :is(button, a)', (bs) => bs.filter((b) => b.getClientRects().length && b.getBoundingClientRect().right > b.closest('.fui-card').getBoundingClientRect().right - 4).map((b) => b.textContent.trim() || b.getAttribute('aria-label')));
      eq(off, [], 'out of the card');
    } finally { await s.close(); }
  });

  await check('on a small phone the buttons of an opened show and of a new connection stay on the screen', async () => {
    const s = await open(process.env.ADMIN_TOKEN, 320, 700); const { page } = s;
    try {
      for (const [route, opener, inside] of [[`/users/${ADMIN}?days=0`, '.show-head', '.season-head .fui-button'], ['/settings/connections', null, '.conn-form .form-actions .fui-button']]) {
        await visit(s, route);
        if (opener) await (await until(() => page.$(opener), opener)).evaluate((b) => b.click());
        else await until(() => page.evaluate(() => { const b = [...document.querySelectorAll('main button')].find((x) => /Add a connection/.test(x.textContent)); if (b) b.click(); return !!b; }), 'Add a connection');
        await until(() => page.$(inside), inside);
        const off = await page.$$eval(inside, (bs) => bs.map((b) => [b.textContent.trim(), Math.round(b.getBoundingClientRect().right)]).filter(([, r]) => r > document.documentElement.clientWidth - 8));
        assert(!off.length, `${route}: past the right edge: ${JSON.stringify(off.slice(0, 3))}`);
      }
    } finally { await s.close(); }
  });

  await check('a phone menu pulled down a little and let go stays; flicked, or left past half its height, it closes', async () => {
    const s = await open(process.env.ADMIN_TOKEN, 390, 800); const { page } = s;
    try {
      await page.setViewport({ width: 390, height: 800, hasTouch: true, isMobile: true });
      for (const style of ['tabs', 'peek', 'address']) {
        await visit(s, '/settings/appearance');
        await until(() => page.$('#f-mobile_menu'), 'the choice of menu');
        await page.select('#f-mobile_menu', style);
        await until(() => page.$(`.fui-mobile-nav--${style}`), `the ${style} menu`);
        const isOpen = () => page.$eval('.fui-mobile-nav', (n) => n.classList.contains('is-open'));
        const top = () => page.$eval('.fui-mobile-nav__sheet', (n) => Math.round(n.getBoundingClientRect().top));
        // Pulls the handle through `ys` (px from where it rests), holds it `still` ms, lets go; opens the menu first if it is shut.
        const pull = async (ys, still) => {
          if (!(await isOpen())) await (await until(() => page.$('.fui-mobile-nav__trigger'), `${style}: its button`)).click();
          await until(isOpen, `${style}: the menu to open`);
          await settled(top);
          const { x, y, height } = await page.$eval('.fui-sheet__grab', (n) => { const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, height: n.parentElement.offsetHeight }; });
          const rest = await top();
          await page.mouse.move(x, y); await page.mouse.down();
          for (const d of ys(height)) await page.mouse.move(x, y + d);
          if (still) await wait(still);
          await page.mouse.up();
          await wait(450);
          return rest;
        };
        for (const [what, ys] of [['a little', () => [20, 50, 80]], ['not quite half', (h) => [h * 0.2, h * 0.42]], ['down and back', () => [30, 90, 40, 0]]]) {
          const rest = await pull(ys, 200);
          assert(await isOpen(), `${style}: pulled ${what} and let go, it closed`);
          eq(await top(), rest, `${style}: pulled ${what}, it is back in its place`);
        }
        await pull((h) => [h * 0.3, h * 0.6], 200);
        assert(!(await isOpen()), `${style}: left past half its height, it stayed`);
        await pull(() => [25, 50, 75, 100], 0);
        assert(!(await isOpen()), `${style}: flicked down, it stayed`);
      }
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
  });

  await check('on a phone the menu is the tab bar until a person picks another in Appearance, and each of the five opens, searches from inside itself, navigates and closes', async () => {
    const STYLES = ['tabs', 'peek', 'full', 'arc', 'address'];
    const DOCKED = ['tabs', 'arc', 'address'];   // these keep a part of the bottom of the screen, and the status bar gives way
    const s = await open(process.env.ADMIN_TOKEN, 390, 800); const { page } = s;
    const nav = (sel) => page.$(`.fui-mobile-nav${sel}`);
    const isOpen = () => page.$eval('.fui-mobile-nav', (n) => n.classList.contains('is-open'));
    const drawn = (sel) => page.$$eval(sel, (es) => es.filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden').length);
    // Links the open menu shows beyond a bar: what a search narrows.
    const trigger = () => until(() => page.$('.fui-mobile-nav__trigger'), 'the button that opens the menu');
    // A press once the button has come to rest (a sheet slides in for 300 ms), saying what it pressed when it cannot.
    const press = async (handle, what) => { await settled(() => handle.evaluate((n) => Math.round(n.getBoundingClientRect().top))); try { await handle.click(); } catch (e) { const box = await handle.evaluate((n) => { const r = n.getBoundingClientRect(); return `${n.className} ${r.x},${r.y} ${r.width}x${r.height} in ${n.parentElement.className} ${getComputedStyle(n).display}`; }).catch(() => '?'); throw new Error(`${what}: ${e.message} (${box})`); } };
    try {
      await page.setViewport({ width: 390, height: 800, hasTouch: true, isMobile: true });
      // A browser context of its own: nothing chosen in it yet.
      await visit(s, '/');
      await until(() => nav('--tabs'), 'the tab bar, before anybody chose');
      eq(await drawn('.fui-desktop-nav'), 0, 'the desktop sidebar drawn on a phone');
      const allowed = (await page.$$eval('.fui-desktop-nav a.fui-desktop-nav__link', (as) => as.map((a) => a.getAttribute('href')))).sort();
      eq(await page.$$eval('.fui-mobile-nav__bar a.fui-mobile-nav__link', (as) => as.length), 4, 'pages in the tab bar');

      for (const style of STYLES) {
        await visit(s, '/settings/appearance');
        await until(async () => (await drawn('#f-mobile_menu')) === 1, 'the choice of menu, on a phone');
        eq(await page.$eval('#f-mobile_menu', (e) => [...e.options].map((o) => o.value)), STYLES, 'the five styles, in FinUI’s order');
        await page.select('#f-mobile_menu', style);
        await until(() => nav(`--${style}`), `the ${style} menu in place at once`);
        eq(await page.$$eval('.fui-mobile-nav', (n) => n.length), 1, `one menu after choosing ${style}`);
        await visit(s, '/');
        await until(() => nav(`--${style}`), `${style} kept by this browser across a reload`);
        eq(await drawn('.statusbar'), DOCKED.includes(style) ? 0 : 1, `${style}: the status bar ${DOCKED.includes(style) ? 'gives way to the menu' : 'stays'}`);
        if (DOCKED.includes(style)) {
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          await wait(150);
          const [end, dock] = await page.evaluate(() => [document.querySelector('.content').lastElementChild.getBoundingClientRect().bottom, document.querySelector('.fui-mobile-nav__dock').getBoundingClientRect().top]);
          assert(end <= dock + 1, `${style}: the end of the page (${end.toFixed(0)}) is under the menu (${dock.toFixed(0)})`);
        }
        // Every page the person may open is in it, and nothing else.
        eq([...new Set(await page.$$eval('.fui-mobile-nav a.fui-mobile-nav__link', (as) => as.map((a) => a.getAttribute('href'))))].sort(), allowed, `${style}: the pages it offers`);

        assert(!(await isOpen()), `${style}: open before anybody asked`);
        await press(await trigger(), `${style}: the button that opens it`);
        await until(isOpen, `${style}: the menu to open`);
        eq(await (await trigger()).evaluate((b) => b.getAttribute('aria-expanded')), 'true', `${style}: the button says the menu is open`);
        await page.keyboard.press('Escape');
        await until(async () => !(await isOpen()), `${style}: Esc to close it`);
        assert(await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('fui-mobile-nav__trigger')), `${style}: the focus back on the button`);

        await press(await trigger(), `${style}: the button, a second time`);
        await until(isOpen, `${style}: the menu to open again`);
        await press(await until(() => page.$('.fui-mobile-nav__search'), `${style}: the menu’s search`), `${style}: the menu’s search`);
        await until(() => page.$('.fui-mobile-nav .fui-search'), `${style}: the search inside the menu`);
        await until(() => page.evaluate(() => document.activeElement?.classList.contains('fui-search__input')), `${style}: the search to take the focus`);
        await page.keyboard.type('pat');
        await until(() => page.$eval('.fui-search__row.is-active', (r) => /Patch notes/.test(r.textContent)).catch(() => false), `${style}: Patch notes first for “pat”`);
        await page.keyboard.press('Enter');
        await until(() => new URL(page.url()).pathname === '/changelog', `${style}: Enter to open it`);
        await until(async () => !(await isOpen()) && !(await page.$('.fui-search')), `${style}: menu and search closed behind it`);
        assert(!s.problems.length, s.problems.join('\n'));
      }

      // A desktop has its sidebar and no choice of mobile menu.
      await page.setViewport({ width: 1440, height: 900 });
      await visit(s, '/settings/appearance');
      await until(() => page.$('#f-finui_preset'), 'Appearance on a desktop');
      eq(await drawn('#f-mobile_menu'), 0, 'the choice of mobile menu shown on a desktop');
      eq(await drawn('.fui-mobile-nav'), 0, 'a mobile menu drawn on a desktop');
      eq(await drawn('.fui-desktop-nav'), 1, 'the sidebar on a desktop');
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
  });

  await check('on a desktop the menu is today’s sidebar until a person picks another in Appearance; each of the eight offers every page and opens one, and the sidebars go to the right', async () => {
    const STYLES = ['sidebar', 'grouped', 'rail', 'search', 'dock', 'command', 'pinned', 'tiles'];
    const SIDES = ['sidebar', 'grouped', 'rail', 'search', 'pinned', 'tiles'];
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    const drawn = (sel) => page.$$eval(sel, (es) => es.filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden').length);
    const rect = (sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; });
    const press = async (sel, what) => { const el = await until(() => page.$(sel), what); await settled(() => el.evaluate((n) => Math.round(n.getBoundingClientRect().top))); await el.click(); };
    // Every load starts with the running version unseen, so Patch notes carries its dot on every style looked at.
    await page.evaluateOnNewDocument(() => { try { localStorage.removeItem('finstats.seenVersion'); } catch {} });
    try {
      await visit(s, '/');
      await until(() => page.$('.fui-desktop-nav--sidebar'), 'today’s sidebar, before anybody chose');
      eq(await drawn('.fui-mobile-nav'), 0, 'the phone’s menu drawn on a desktop');
      const allowed = (await page.$$eval('.fui-desktop-nav a.fui-desktop-nav__link', (as) => as.map((a) => a.getAttribute('href')))).sort();
      const allowedNames = (await page.$$eval('.fui-desktop-nav a.fui-desktop-nav__link .fui-desktop-nav__label', (ls) => ls.map((l) => l.textContent))).sort();
      assert(allowed.includes('/activity') && allowed.includes('/settings'), `the sidebar’s pages: ${allowed.join(' ')}`);

      for (const style of STYLES) {
        await visit(s, '/settings/appearance');
        await until(async () => (await drawn('#f-desktop_menu')) === 1, 'the choice of menu, on a desktop');
        eq(await drawn('#f-mobile_menu'), 0, 'the phone’s choice shown on a desktop');
        eq(await page.$eval('#f-desktop_menu', (e) => [...e.options].map((o) => o.value)), STYLES, 'the eight styles, in FinUI’s order');
        await page.select('#f-desktop_menu', style);
        await until(() => page.$(`.fui-desktop-nav--${style}`), `${style} in place at once`);
        eq(await page.$$eval('.fui-desktop-nav', (n) => n.length), 1, `one menu after choosing ${style}`);
        await until(async () => (await drawn('#desktop_side')) === (SIDES.includes(style) ? 1 : 0), `${style}: the switch to the right ${SIDES.includes(style) ? 'offered' : 'not offered'}`);
        await visit(s, '/');
        await until(() => page.$(`.fui-desktop-nav--${style}`), `${style} kept by this browser across a reload`);
        if (style === 'command') {
          // The command bar keeps no list on screen: its pages are what its search offers before a word is typed.
          await press('.fui-desktop-nav__trigger', 'command: the bar');
          await until(() => page.$('.fui-desktop-nav .fui-search .fui-search__row'), 'command: the search with its pages');
          eq((await page.$$eval('.fui-search__row .fui-search__label', (ls) => ls.map((l) => l.textContent))).sort(), allowedNames, 'command: the pages it offers');
          await page.keyboard.press('Escape');
          await until(async () => !(await page.$('.fui-search')), 'command: Esc to put the search away');
        } else eq([...new Set(await page.$$eval('.fui-desktop-nav a.fui-desktop-nav__link', (as) => as.map((a) => a.getAttribute('href'))))].sort(), allowed, `${style}: the pages it offers`);
        // Something new is marked on its page, not beside it: every dot drawn lies within its link's box. 2.2.0: the dock's
        // Patch notes dot floated off to the right of its icon.
        const dots = await page.$$eval('.fui-desktop-nav .fui-desktop-nav__dot', (ds) => ds.filter((d) => !d.hidden && d.getClientRects().length && getComputedStyle(d).opacity !== '0').length);
        assert(dots >= 1 || style === 'rail' || style === 'command', `${style}: no dot drawn to look at (Patch notes is never seen on a page load here)`);
        const loose = await page.$$eval('.fui-desktop-nav .fui-desktop-nav__dot', (ds) => ds.filter((d) => !d.hidden && d.getClientRects().length && getComputedStyle(d).opacity !== '0').map((d) => {
          const r = d.getBoundingClientRect(), a = d.closest('a').getBoundingClientRect();
          return r.left >= a.left - 1 && r.right <= a.right + 1 && r.top >= a.top - 1 && r.bottom <= a.bottom + 1 ? null : `${d.closest('a').getAttribute('href')}: dot ${Math.round(r.left)}–${Math.round(r.right)} outside ${Math.round(a.left)}–${Math.round(a.right)}`;
        }).filter(Boolean));
        eq(loose, [], `${style}: dots off their pages`);
        if (style === 'dock') {
          // A page drawn as its icon alone wears the dot on the icon's corner, as an app's badge does.
          const off = await page.$$eval('.fui-desktop-nav .fui-desktop-nav__dot', (ds) => ds.filter((d) => !d.hidden).map((d) => {
            const r = d.getBoundingClientRect(), i = d.closest('a').querySelector('svg').getBoundingClientRect();
            return r.left < i.right + 2 && r.right > i.left && r.top < i.bottom && r.bottom > i.top - 4 ? null : `dot at ${Math.round(r.left)},${Math.round(r.top)}, icon ${Math.round(i.left)}–${Math.round(i.right)},${Math.round(i.top)}`;
          }).filter(Boolean));
          eq(off, [], 'dock: a dot beside its icon rather than on it');
        }
        // Nothing of the page is under the menu.
        const nav = await rect('.fui-desktop-nav__frame');
        const content = await rect('.content');
        assert(content.left >= nav.right - 1 || content.right <= nav.left + 1 || content.top >= nav.bottom - 1 || content.bottom <= nav.top + 1 || style === 'dock' || style === 'command',
          `${style}: the page (${JSON.stringify(content)}) lies under the menu (${JSON.stringify(nav)})`);
        if (style === 'dock') {
          eq((await rect('.statusbar')).top, 0, 'dock: the status bar moves to the top');
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await wait(150);
          const [end, dock] = await page.evaluate(() => [document.querySelector('.content').lastElementChild.getBoundingClientRect().bottom, document.querySelector('.fui-desktop-nav__frame').getBoundingClientRect().top]);
          assert(end <= dock + 1, `dock: the end of the page (${end.toFixed(0)}) is under the dock (${dock.toFixed(0)})`);
          await page.evaluate(() => window.scrollTo(0, 0));
        } else assert((await rect('.statusbar')).top > 800, `${style}: the status bar left the bottom`);

        // Opening a page from it.
        if (style === 'command') {
          await press('.fui-desktop-nav__trigger', 'command: the bar');
          await until(() => page.$('.fui-desktop-nav .fui-search'), 'command: the bar turns into the search');
          await page.keyboard.type('pat');
          await until(() => page.$eval('.fui-search__row.is-active', (r) => /Patch notes/.test(r.textContent)).catch(() => false), 'command: Patch notes first for “pat”');
          await page.keyboard.press('Enter');
          await until(() => new URL(page.url()).pathname === '/changelog', 'command: Enter to open it');
          await until(async () => !(await page.$('.fui-search')), 'command: the search closed behind it');
        } else {
          await press('.fui-desktop-nav a.fui-desktop-nav__link[href="/activity"]', `${style}: Activity`);
          await until(() => new URL(page.url()).pathname === '/activity', `${style}: Activity opened`);
          await until(() => page.$('.fui-desktop-nav a.fui-desktop-nav__link.is-current[href="/activity"][aria-current="page"]'), `${style}: Activity marked as the open page`);
        }

        if (SIDES.includes(style)) {
          await visit(s, '/settings/appearance');
          await press('#desktop_side [role="switch"]', `${style}: the switch to the right`);
          await until(() => page.$('.fui-desktop-nav--right'), `${style}: on the right at once`);
          await visit(s, '/');
          await until(() => page.$(`.fui-desktop-nav--${style}.fui-desktop-nav--right`), `${style}: kept on the right across a reload`);
          const [n2, c2] = [await rect('.fui-desktop-nav__frame'), await rect('.content')];
          assert(n2.left > 1440 / 2 && c2.right <= n2.left + 1, `${style}: on the right with the page beside it (${JSON.stringify(n2)} / ${JSON.stringify(c2)})`);
          await visit(s, '/settings/appearance');
          await press('#desktop_side [role="switch"]', `${style}: the switch back to the left`);
          await until(async () => !(await page.$('.fui-desktop-nav--right')), `${style}: back on the left`);
        }

        if (style === 'pinned') {
          await visit(s, '/');
          eq(await page.$$eval('.fui-desktop-nav__pins a.fui-desktop-nav__link', (as) => as.map((a) => a.getAttribute('href'))), ['/', `/users/${ADMIN}`, '/activity', '/libraries'], 'pinned: the primary pages before anybody pinned');
          await page.hover('.fui-desktop-nav__group a.fui-desktop-nav__link[href="/recap"]');
          await press('.fui-desktop-nav__pin[data-key="/recap"]', 'pinned: the pin beside Recap');
          await until(() => page.$('.fui-desktop-nav__pins a.fui-desktop-nav__link[href="/recap"]'), 'pinned: Recap pinned');
          await visit(s, '/');
          await until(() => page.$('.fui-desktop-nav__pins a.fui-desktop-nav__link[href="/recap"]'), 'pinned: Recap still pinned after a reload');
        }
        if (style === 'rail') {
          // A rail that opens: the pointer on it unfolds the whole sidebar, names and groups, over the page; the page stays put.
          await visit(s, '/');
          const width = () => page.$eval('.fui-desktop-nav__frame', (f) => Math.round(f.getBoundingClientRect().width));
          const before = (await rect('.content')).left;
          eq(await width(), 60, 'rail: as wide as its icons');
          await page.hover('.fui-desktop-nav__frame a.fui-desktop-nav__link[href="/activity"]');
          await until(async () => (await settled(width)) >= 220, 'rail: open under the pointer');
          eq(await page.$eval('.fui-desktop-nav__frame a.fui-desktop-nav__link[href="/activity"] .fui-desktop-nav__label', (l) => getComputedStyle(l).opacity), '1', 'rail: the names shown when open');
          eq((await rect('.content')).left, before, 'rail: the page moved when it opened');
          await page.mouse.move(1000, 500);
          await until(async () => (await settled(width)) === 60, 'rail: closed again when the pointer leaves');
          // Closed, its list of pages draws no scrollbar: 2.2.0 scrolled the hidden names sideways, a bar under the last
          // page, and on a short window (150 % zoom) a vertical one in the 60 px too. It still scrolls by the wheel.
          const bars = () => page.$eval('.fui-desktop-nav__frame .fui-desktop-nav__nav', (n) => JSON.stringify({ across: n.offsetHeight - n.clientHeight, down: n.offsetWidth - n.clientWidth, sideways: n.scrollWidth > n.clientWidth && getComputedStyle(n).overflowX !== 'hidden' }));
          eq(await bars(), JSON.stringify({ across: 0, down: 0, sideways: false }), 'rail: a scrollbar drawn in the closed rail');
          await page.setViewport({ width: 1440, height: 520 });
          await until(async () => (await settled(width)) === 60, 'rail: closed on a short window');
          assert(await page.$eval('.fui-desktop-nav__frame .fui-desktop-nav__nav', (n) => n.scrollHeight > n.clientHeight), 'rail: the short window did not make the list overflow (the check proves nothing)');
          eq(await bars(), JSON.stringify({ across: 0, down: 0, sideways: false }), 'rail: a scrollbar drawn in the closed rail on a short window');
          await page.setViewport({ width: 1440, height: 900 });
          // A page chosen with the pointer is not the keyboard in the rail: once the pointer leaves, it closes. 2.2.0 held it
          // open on the link the click had focused, until a click somewhere else.
          await page.hover('.fui-desktop-nav__frame a.fui-desktop-nav__link[href="/settings"]');
          await until(async () => (await settled(width)) >= 220, 'rail: open under the pointer again');
          await page.click('.fui-desktop-nav__frame a.fui-desktop-nav__link[href="/settings"]');
          await until(() => /\/settings/.test(page.url()), 'rail: Settings opened from it');
          await page.mouse.move(1000, 500);
          await until(async () => (await settled(width)) === 60, 'rail: closed once the pointer left, after a page was chosen in it');
          // The keyboard still opens it: Tab into it shows the whole sidebar.
          await page.$eval('.fui-desktop-nav__frame a.fui-desktop-nav__link[href="/activity"]', (a) => a.focus());
          await page.keyboard.press('Tab');
          await until(async () => (await settled(width)) >= 220, 'rail: open while the keyboard is in it');
          await page.$eval('main a[href], main button', (e) => e.focus());
        }
        if (style === 'rail') {
          // Ctrl+Space from the page opens search in the rail, all the way open; Esc puts it back into a closed rail. 2.2.0: the
          // search shrank towards an open rail while the closed one faded in over it, both on screen at once, and the rail
          // then stayed open, the focus left on its search button, until a pointer came and went.
          await visit(s, '/');
          const width = () => page.$eval('.fui-desktop-nav:not([aria-hidden]) .fui-desktop-nav__frame', (f) => Math.round(f.getBoundingClientRect().width));
          await page.mouse.move(1000, 500);
          await page.$eval('main a[href]', (a) => a.focus());
          const had = await page.evaluate(() => document.activeElement.getAttribute('href'));
          await page.keyboard.down('Control'); await page.keyboard.press('Space'); await page.keyboard.up('Control');
          await until(() => page.$('.fui-desktop-nav.is-searching .fui-search'), 'rail: search open in the rail');
          await wait(600);
          await page.keyboard.press('Escape');
          // While it closes, the snapshot laid over it is the rail it closes into, as wide as the rail it leaves.
          const overlaid = await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
            const g = document.querySelector('.fui-desktop-nav[aria-hidden="true"] .fui-desktop-nav__frame');
            done(g ? Math.round(g.getBoundingClientRect().width) : null);
          }))));
          // And the search really shrinks into it: half way through, the shape is cut well in from the right. 2.2.0 measured
          // the rail it closes into while the rail's own width was still sliding, as wide as the search, so the shape stayed
          // whole until it vanished: an empty 420 px panel over the page beside the closed rail.
          const cutIn = await page.evaluate(() => new Promise((done) => setTimeout(() => {
            const f = document.querySelector('.fui-desktop-nav:not([aria-hidden]) .fui-desktop-nav__frame');
            const m = /inset\(([-\d.]+)px(?: ([-\d.]+)px)?/.exec(getComputedStyle(f).clipPath);
            done(m ? Number(m[2] ?? m[1]) : null);
          }, 170)));
          assert(cutIn !== null && cutIn > 100, `rail: the search did not shrink as it closed (its right edge cut in by ${cutIn} px half way through)`);
          await until(async () => !(await page.$('.fui-desktop-nav.is-searching, .fui-desktop-nav[aria-hidden="true"]')), 'rail: search put away');
          const after = await settled(width);
          eq(after, 60, 'rail: closed again once search is put away, with no pointer on it');
          if (overlaid !== null) eq(overlaid, after, 'rail: the menu faded in as search closes is not the one it closes into');
          eq(await page.evaluate(() => document.activeElement.getAttribute('href')), had, 'rail: the focus went back to the page, where Ctrl+Space was pressed');
          // A page chosen in the rail with the pointer leaves its link the focus; Ctrl+Space then Esc must not hand that back as
          // the keyboard's, which opens the rail (2.2.0): a click's focus is let go, the rail stays closed.
          await page.hover('.fui-desktop-nav__frame a.fui-desktop-nav__link[href="/activity"]');
          await page.click('.fui-desktop-nav__frame a.fui-desktop-nav__link[href="/activity"]');
          await until(() => /\/activity/.test(page.url()), 'rail: Activity opened from it');
          await page.mouse.move(1000, 500);
          await until(async () => (await settled(width)) === 60, 'rail: closed after Activity was chosen in it');
          await page.keyboard.down('Control'); await page.keyboard.press('Space'); await page.keyboard.up('Control');
          await until(() => page.$('.fui-desktop-nav.is-searching .fui-search'), 'rail: search open again');
          await wait(600);
          await page.keyboard.press('Escape');
          await until(async () => !(await page.$('.fui-desktop-nav.is-searching, .fui-desktop-nav[aria-hidden="true"]')), 'rail: put away after a page chosen in it');
          eq(await settled(width), 60, 'rail: closed after Esc, when the focus Ctrl+Space found was a click\'s on one of its pages');
          // Closed before it has finished opening, the rail keeps its own animation: the close kept the open's "no transition"
          // as the value to put back, and from then on the rail opened and shut with none (2.2.0).
          const moves = () => page.$eval('.fui-desktop-nav:not([aria-hidden]) .fui-desktop-nav__frame', (f) => getComputedStyle(f).transitionDuration);
          const moved = await moves();
          assert(parseFloat(moved) > 0, `rail: no transition to keep (${moved}); the check proves nothing`);
          await page.keyboard.down('Control'); await page.keyboard.press('Space'); await page.keyboard.up('Control');
          await until(() => page.$('.fui-desktop-nav.is-searching .fui-search'), 'rail: search open, to close at once');
          await wait(120);
          await page.keyboard.press('Escape');
          await until(async () => !(await page.$('.fui-desktop-nav.is-searching, .fui-desktop-nav[aria-hidden="true"]')), 'rail: put away before it had finished opening');
          await wait(600);
          eq(await moves(), moved, 'rail: its animation lost after search was closed while it opened');
          // Opened from the rail's own search by the keyboard, Esc gives the keyboard's focus back to that button.
          await page.$eval('main a[href], main button', (e) => e.focus());
          await page.keyboard.down('Shift'); await page.keyboard.press('Tab'); await page.keyboard.up('Shift');
          await page.$eval('.fui-desktop-nav__search-btn', (b) => b.focus());
          await page.keyboard.press('Enter');
          await until(() => page.$('.fui-desktop-nav.is-searching .fui-search'), 'rail: search open from its button, by the keyboard');
          await wait(600);
          // The snapshot laid over a close is the rail it closes into, also when the rail stays open: drawn from a copy that
          // has neither the pointer nor the focus, it showed the closed one over a search closing into the open one.
          const snapshotNow = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
            const g = document.querySelector('.fui-desktop-nav[aria-hidden="true"] .fui-desktop-nav__frame');
            done(g ? Math.round(g.getBoundingClientRect().width) : null);
          }))));
          await page.keyboard.press('Escape');
          const heldSnapshot = await snapshotNow();
          await until(async () => !(await page.$('.fui-desktop-nav.is-searching, .fui-desktop-nav[aria-hidden="true"]')), 'rail: put away again');
          assert(await page.evaluate(() => !!document.activeElement?.closest('.fui-desktop-nav__search-btn')), 'rail: the keyboard\'s focus not back on the search it was opened from');
          const held = await settled(width);
          assert(held >= 220, `rail: not held open by the keyboard's focus on its search (${held})`);
          if (heldSnapshot !== null) eq(heldSnapshot, held, 'rail: the menu faded in as search closes is not the open rail it closes into');
          // Ctrl+Space with nothing focused: Esc has nothing to give back, so the search's focus is let go before the close is
          // measured, or it closed into a rail held open by its own field and only then snapped shut.
          await page.evaluate(() => document.activeElement?.blur());
          await until(async () => (await settled(width)) === 60, 'rail: closed with nothing focused');
          await page.keyboard.down('Control'); await page.keyboard.press('Space'); await page.keyboard.up('Control');
          await until(() => page.$('.fui-desktop-nav.is-searching .fui-search'), 'rail: search open with nothing focused');
          await wait(600);
          await page.keyboard.press('Escape');
          const bareSnapshot = await snapshotNow();
          await until(async () => !(await page.$('.fui-desktop-nav.is-searching, .fui-desktop-nav[aria-hidden="true"]')), 'rail: put away with nothing to give the focus back to');
          eq(await settled(width), 60, 'rail: closed after Esc with nothing focused');
          if (bareSnapshot !== null) eq(bareSnapshot, 60, 'rail: the menu faded in as search closes, with nothing focused, is not the closed rail');
          await page.$eval('main a[href], main button', (e) => e.focus());
        }
        if (style === 'dock') {
          // Tucked away while the page is scrolled down; back on scrolling up, or with the pointer at the bottom edge.
          await visit(s, '/');
          await page.mouse.move(700, 300);
          const top = () => settled(() => page.$eval('.fui-desktop-nav__frame', (f) => Math.round(f.getBoundingClientRect().top)));
          const shown = async () => (await top()) < 900;
          assert(await shown(), 'dock: there at the top of the page');
          await page.mouse.wheel({ deltaY: 600 });
          await until(async () => !(await shown()), 'dock: gone while scrolling down');
          await page.mouse.wheel({ deltaY: -200 });
          await until(shown, 'dock: back on scrolling up');
          await page.mouse.wheel({ deltaY: 600 });
          await until(async () => !(await shown()), 'dock: gone again');
          await page.mouse.move(700, 895);
          await until(shown, 'dock: back with the pointer at the bottom edge');
          await page.mouse.move(700, 300);
          await page.evaluate(() => window.scrollTo(0, 0));
          // Pages opened from the dock itself leave the pressed link focused; that is not somebody using it from the keyboard,
          // and it still goes away on scrolling down. 2.2.0: after Settings and then Home from the dock, it stayed for good.
          await press('.fui-desktop-nav a.fui-desktop-nav__link[href="/settings"]', 'dock: Settings');
          await until(() => new URL(page.url()).pathname.startsWith('/settings'), 'dock: Settings opened');
          await press('.fui-desktop-nav a.fui-desktop-nav__link[href="/"]', 'dock: Home');
          await until(() => new URL(page.url()).pathname === '/', 'dock: Home opened');
          await page.mouse.move(700, 300);
          await page.mouse.wheel({ deltaY: 600 });
          await until(async () => !(await shown()), 'dock: gone while scrolling down after pages opened from it');
          await page.evaluate(() => window.scrollTo(0, 0));
        }
        if (style === 'tiles') eq(new Set(await page.$$eval('.fui-desktop-nav__tile', (ts) => ts.map((t) => [...t.classList].find((c) => /--\d/.test(c))))).size, 4, 'tiles: four colours, one a group');
        assert(!s.problems.length, s.problems.join('\n'));
      }
    } finally { await s.close(); }
  });

  await check('search grows out of every menu, in the menu or in the page as this browser chose, and never as a dialog', async () => {
    const DESKTOP = ['sidebar', 'grouped', 'rail', 'search', 'dock', 'command', 'pinned', 'tiles'], PHONE = ['tabs', 'peek', 'full', 'arc', 'address'];
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    const focused = () => page.evaluate(() => document.activeElement?.classList.contains('fui-search__input'));
    try {
      // The choice is in Appearance, at both widths, and is kept by this browser.
      await visit(s, '/settings/appearance');
      const modeSel = await until(() => page.$('#f-search_mode'), 'the choice of where search opens');
      eq(await modeSel.evaluate((e) => [...e.options].map((o) => o.value)), ['menu', 'page'], 'in the menu, or in the page');
      eq(await modeSel.evaluate((e) => e.value), 'menu', 'in the menu, before anybody chose');
      for (const [width, height, styles, key] of [[1440, 900, DESKTOP, 'finstats.desktopNav'], [390, 800, PHONE, 'finstats.mobileNav']]) {
        await page.setViewport({ width, height, hasTouch: width < 800, isMobile: width < 800 });
        for (const mode of ['menu', 'page']) for (const style of styles) {
          const what = `${style}, ${mode}`;
          await page.evaluate((k, st, m) => { localStorage.setItem(k, st); localStorage.setItem('finstats.searchMode', m); }, key, style, mode);
          await visit(s, '/');
          // A phone opens it from the top bar's search; a computer from Ctrl+Space, which starts at the menu's own search.
          if (width < 800) await (await until(() => page.$('.topbar-search'), `${what}: the top bar’s search`)).click();
          else { await page.keyboard.down('Control'); await page.keyboard.press('Space'); await page.keyboard.up('Control'); }
          const where = mode === 'menu' ? (width < 800 ? '.fui-mobile-nav .fui-search' : '.fui-desktop-nav .fui-search') : '.page-search .fui-search';
          await until(() => page.$(where), `${what}: the search ${mode === 'menu' ? 'inside the menu' : 'in the page'}`);
          await until(focused, `${what}: the search to take the focus`);
          eq(await page.$('.fui-modal__overlay'), null, `${what}: a dialog`);
          if (style === 'command' && mode === 'menu') {
            // The command bar's name turns into the field where it stood: under its own place, and the bar keeps its ends.
            await settled(() => page.$eval('.fui-search__bar', (b) => Math.round(b.getBoundingClientRect().left)), 3000);
            const [bar, me] = await page.evaluate(() => [document.querySelector('.fui-search').getBoundingClientRect().toJSON(), !!document.querySelector('.fui-desktop-nav__me-btn')?.getClientRects().length]);
            assert(me, 'command: the avatar went while searching');
            assert(Math.abs((bar.left + bar.right) / 2 - width / 2) < 40, `command: the search off centre (${Math.round(bar.left)}–${Math.round(bar.right)} of ${width})`);
          }
          // Seen, not only there: once it has settled, the field is drawn whole and the first results are on screen.
          // 2.2.0: the dock's card squeezed its results to 4 px and nothing said so.
          const seen = () => page.evaluate(() => {
            const bar = document.querySelector('.fui-search__bar').getBoundingClientRect();
            const rows = [...document.querySelectorAll('.fui-search__row')].slice(0, 3).map((r) => r.getBoundingClientRect());
            const inView = (r) => r.height >= 30 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
            return JSON.stringify({ bar: inView(bar) && bar.width >= 200, rows: rows.length === 3 && rows.every(inView) });
          });
          await until(async () => (await settled(seen, 3000)) === JSON.stringify({ bar: true, rows: true }), `${what}: the field and its first results on screen (${await seen()})`);
          await page.keyboard.press('Escape');
          if (width < 800 && mode === 'menu') {
            // The dimming goes with the search: 2.2.0 held the scrim at full strength for the whole shrink, then dropped it in
            // one frame, the page snapping back from dark once the search had already gone.
            const dim = await page.evaluate(() => new Promise((done) => setTimeout(() => done(Number(getComputedStyle(document.querySelector('.fui-mobile-nav__scrim')).opacity)), 200)));
            assert(dim > 0 && dim < 0.9, `${what}: the scrim at ${dim} 200 ms into the close, not fading with the search`);
          }
          await until(async () => !(await page.$('.fui-search')), `${what}: Esc to close it`);
          if (width >= 800) {
            // Back where Ctrl+Space was pressed: the page, not the menu's search, or a rail would be held open by the focus
            // (2.2.0). And quietly: a tooltip popping up over the dock as it closed read as a glitch.
            await until(() => page.evaluate(() => !document.activeElement?.closest('.fui-desktop-nav')), `${what}: the focus back in the page, out of the menu`);
            await wait(250);
            eq(await page.$$eval('.fui-desktop-nav__tip', (ts) => ts.filter((t) => getComputedStyle(t).opacity !== '0').length), 0, `${what}: a tooltip shown as the search closed`);
          }
          if (width >= 800) { await page.keyboard.down('Control'); await page.keyboard.press('Space'); await page.keyboard.up('Control'); }
          else await (await page.$('.topbar-search')).click();
          await until(focused, `${what}: open again`);
          await page.keyboard.type('pat');
          await until(() => page.$eval('.fui-search__row.is-active', (r) => /Patch notes/.test(r.textContent)).catch(() => false), `${what}: Patch notes first for “pat”`);
          await page.keyboard.press('Enter');
          await until(() => new URL(page.url()).pathname === '/changelog', `${what}: Enter to open it`);
          await until(async () => !(await page.$('.fui-search')), `${what}: the search closed behind it`);
          assert(!s.problems.length, `${what}: ${s.problems.join('\n')}`);
        }
      }
    } finally { await s.close(); }
  });

  await check('search opens and closes and leaves nothing behind even while the browser draws no animation at all', async () => {
    // A hidden tab holds animations still. Search morphs out of the menu with a snapshot laid over it; 2.2.0's first morph
    // waited on the animation to take the snapshot away and the search with it, so a stalled one left both on the page.
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    const cdp = await page.target().createCDPSession();
    try {
      await visit(s, '/');
      for (const style of ['dock', 'sidebar', 'command']) {
        await page.evaluate((st) => localStorage.setItem('finstats.desktopNav', st), style);
        await visit(s, '/');
        await cdp.send('Animation.enable');
        await cdp.send('Animation.setPlaybackRate', { playbackRate: 0 });
        await page.keyboard.down('Control'); await page.keyboard.press('Space'); await page.keyboard.up('Control');
        await until(() => page.$('.fui-search'), `${style}: the search, with nothing moving`);
        await until(async () => (await page.$$eval('.fui-desktop-nav', (n) => n.length)) === 1, `${style}: the snapshot taken away though it never faded`, 3000);
        await page.keyboard.press('Escape');
        await until(async () => !(await page.$('.fui-search')) && (await page.$$eval('.fui-desktop-nav', (n) => n.length)) === 1, `${style}: the search and its snapshot gone though nothing moved`, 3000);
        await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 });
      }
    } finally { await s.close(); }
  });

  // Simple mode: a second layout of FinStats, chosen per browser in Appearance, laid out the way people who come from a
  // Plex stats server know: a bar across the top, and only its own half of FinStats loaded.
  const LAYOUT_KEY = 'finstats.layout';
  const simpleOpen = async (token, width, height, { light = false } = {}) => {
    const s = await open(token, width, height);
    if (light) { await s.page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]); await s.page.evaluateOnNewDocument((k) => { try { localStorage.setItem(k, 'light'); } catch {} }, THEME_KEY); }
    await s.page.evaluateOnNewDocument((k) => {
      try { localStorage.setItem(k, 'simple'); } catch {}
      // What the page said its layout was before any module ran: theme.js has to have set it by then.
      document.addEventListener('readystatechange', () => { if (document.readyState === 'interactive') window.__layoutAtParse = document.documentElement.dataset.layout || ''; });
    }, LAYOUT_KEY);
    return s;
  };
  const simpleLinks = (page) => page.$$eval('.fui-top-bar--solid .fui-top-bar__nav a', (as) => as.map((a) => a.getAttribute('href')));

  await check('Simple mode: a bar across the top instead of the menu, set before the first paint, and only its own half of FinStats loaded', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    const scripts = [];
    page.on('request', (r) => { const u = r.url(); if (u.startsWith(BASE + '/assets/') && /\.(js|css)$/.test(new URL(u).pathname)) scripts.push(new URL(u).pathname); });
    try {
      await visit(s, '/');
      await until(() => page.$('.fui-top-bar--solid'), 'the top bar');
      eq(await page.evaluate(() => window.__layoutAtParse), 'simple', 'the layout was not set before the modules ran');
      eq(await page.$$eval('.fui-desktop-nav, .fui-mobile-nav, .sidebar', (x) => x.length), 0, 'the FinStats menu is drawn too');
      eq(await simpleLinks(page), ['/', '/libraries', '/users', '/history', '/graphs'], 'the bar’s sections');
      eq(await page.$eval('.fui-top-bar--solid .fui-top-bar__brand', (b) => b.textContent.trim()), 'FinStats', 'the bar carries FinStats’ own name');
      const theirs = scripts.filter((u) => /^\/assets\/(finmotion\/|js\/pages\/|js\/shell\.js|js\/search\.js|js\/widgets\.js)/.test(u));
      eq(theirs, [], 'Simple mode loaded FinStats’ own pages or its motion');
      for (const path of ['/recap', '/together', '/pipeline', '/security', '/server', '/playback', '/activity']) {
        await visit(s, path);
        await until(() => page.evaluate(() => /Page not found/.test(document.querySelector('main')?.innerText || '')), `${path} to be no page in Simple mode`);
      }
      await visit(s, '/');
      await (await until(() => page.$('.simple-gear'), 'the gear')).click();
      const items = await until(() => page.$$eval('.fui-context-menu [role="menuitem"]', (m) => m.map((x) => x.textContent.trim())).then((x) => x.length && x), 'the gear’s menu');
      for (const want of ['Settings', 'Patch notes', 'Sign out']) assert(items.includes(want), `the gear lacks ${want}: ${items}`);
      const notes = await page.$$eval('.fui-context-menu a[role="menuitem"]', (as) => as.find((a) => a.textContent.trim() === 'Patch notes')?.getAttribute('href'));
      eq(notes, '/changelog', 'Patch notes in the gear');
      await visit(s, notes);
      await until(() => page.evaluate(() => /\d+\.\d+\.\d+/.test(document.querySelector('main')?.innerText || '')), 'the patch notes in Simple mode');
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
  });

  const SIMPLE_REL = '#simple-changelog .simple-release';
  await check('Simple patch notes: every release, plainly, each kind named once over its notes, and a version list to jump by', async () => {
    // Every release there is, fifty an answer: the first answer tells the newest two (2.5.0), and the page draws the rest as it is read.
    const { versions, current } = (await call('/api/changelog')).json, releases = [];
    while (releases.length < versions.length) releases.push(...(await call(`/api/changelog?from=${versions[releases.length].version}&limit=50`)).json.releases);
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    const scripts = [];
    page.on('request', (r) => { const u = r.url(); if (/\/assets\/js\/pages\//.test(u)) scripts.push(new URL(u).pathname); });
    try {
      await visit(s, '/changelog');
      await until(() => page.$(SIMPLE_REL), 'the releases');
      eq(scripts, [], 'Simple mode loaded the FinStats layout’s page for it');
      eq(await page.$$('#simple-changelog .cl-row, #simple-changelog .cl-nav, .page-header'), [], 'the FinStats layout’s patch notes in Simple mode');
      // One readable column in the middle of a wide window, its head over its notes, not a column against the left edge.
      const box = await page.evaluate(() => {
        const r = (q) => document.querySelector(q).getBoundingClientRect(), main = r('.simple-main'), page = r('#simple-changelog'), note = r('.simple-release__notes'), title = r('.simple-page-title');
        return { left: Math.round(page.left - main.left), right: Math.round(main.right - page.right), width: Math.round(page.width), title: Math.round(title.left), head: Math.round(r('.simple-release__head').left) };
      });
      assert(Math.abs(box.left - box.right) <= 2 && box.left > 100, `the patch notes are not in the middle: ${JSON.stringify(box)}`);
      assert(box.width <= 1000, `a line runs too wide to read: ${box.width}`);
      eq(box.title, box.head, 'the page title and the releases do not line up');
      // The list names every version from the start; the releases are all there once the page is read to its end.
      const options = await page.$$eval('#simple-changelog-jump option', (o) => o.map((x) => x.value).filter(Boolean));
      eq(options, versions.map((r) => r.version), 'the version list');
      await readAll(page, SIMPLE_REL);
      const drawn = await page.$$eval(SIMPLE_REL, (rs) => rs.map((r) => ({
        id: r.id, title: r.querySelector('.simple-release__title')?.textContent || null,
        kinds: [...r.querySelectorAll('h3')].map((x) => x.textContent.trim()), notes: [...r.querySelectorAll('ul')].map((u) => u.children.length),
        now: !!r.querySelector('.simple-release__now') })));
      eq(drawn.map((r) => r.id), releases.map((r) => `v${r.version}`), 'every release, newest first');
      for (const [i, r] of releases.entries()) {
        eq(drawn[i].kinds, r.groups.map((g) => g.kind), `${r.version}: each kind named once`);
        eq(drawn[i].notes, r.groups.map((g) => g.items.length), `${r.version}: every note`);
        eq(drawn[i].now, r.version === current, `${r.version}: running now`);
        if (r.version.endsWith('.0') && r.summary) eq(drawn[i].title, r.summary, `${r.version}: its series title`);
      }
      eq((await page.$$('#simple-changelog .cl-gap')).length, 0, 'a block is left when everything is told');
      const text = await page.$eval('#simple-changelog', (e) => e.innerText);
      assert(!/\*\*|`/.test(text), 'raw Markdown printed');
      // One from the middle comes to the top; the very first, last on the page, comes into view.
      for (const [v, top] of [[releases[Math.floor(releases.length / 2)].version, true], [releases.at(-1).version, false]]) {
        await page.select('#simple-changelog-jump', v);
        await until(() => page.$eval(`[id="v${v}"]`, (e, top) => { const t = e.getBoundingClientRect().top; return t >= 0 && t < (top ? 200 : innerHeight - 40); }, top), `${v} brought into view`);
      }
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
  });
  await check('Simple mode: its Patch notes open on the newest releases, its list goes to any, and reading on draws them all', async () => {
    const { versions, releases } = (await call('/api/changelog')).json, order = versions.map((v) => v.version);
    const t = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900);
    const requests = asked(t.page);
    try {
      await visit(t, '/changelog');
      await until(() => t.page.$(SIMPLE_REL), 'the releases');
      eq(await drawnOf(t.page, SIMPLE_REL), releases.map((r) => r.version), 'what it opens on is the first answer');
      eq(requests, [''], 'the page asked for more than its first answer before anything was read');
      eq(await t.page.$$eval('#simple-changelog-jump option', (o) => o.map((x) => x.value).filter(Boolean)), order, 'the version list');
      eq((await t.page.$$('main .fui-skeleton, #simple-changelog .fui-skeleton')).length, 0, 'a skeleton is left on a page that has loaded');
      eq((await t.page.$$('#simple-changelog .cl-gap')).length, 1, 'blocks standing for what is not told yet');
      const deep = order[Math.floor(order.length * 0.7)];
      await t.page.select('#simple-changelog-jump', deep);
      await until(() => t.page.$eval(`[id="v${deep}"]`, (e) => { const y = e.getBoundingClientRect().top; return y >= 0 && y < 200 && document.activeElement === e.querySelector('h2'); }), `${deep} at the top, its heading focused`);
      const after = await drawnOf(t.page, SIMPLE_REL);
      assert(after.length < order.length * 0.7, `the jump drew ${after.length} of the ${order.length} releases`);
      eq(after, order.filter((v) => after.includes(v)), 'what is drawn is out of order');
      await until(() => new URL(t.page.url()).hash === `#v${deep}`, `the address to name ${deep}`);
      await t.page.evaluate(() => scrollTo(0, 0));
      eq(await readAll(t.page, SIMPLE_REL), order);
      eq(await drawnOf(t.page, SIMPLE_REL), order, 'every release once, in order');
      await t.page.goto('about:blank');
      await visit(t, `/changelog#v${deep}`);
      await until(() => t.page.$eval(`[id="v${deep}"]`, (e) => Math.abs(e.getBoundingClientRect().top) < 200), `/changelog#v${deep} to open on it`);
      assert(!t.problems.length, t.problems.join('\n'));
    } finally { requests.stop(); await t.close(); }
  });

  for (const [label, width, light] of [['dark, phone', 390, false], ['light, desktop', 1440, true]]) {
    await check(`Simple patch notes, ${label}: nothing unreadable or out of the page`, async () => {
      const s = await simpleOpen(process.env.ADMIN_TOKEN, width, 900, { light }); const { page } = s;
      try {
        await visit(s, '/changelog');
        await until(() => page.$('#simple-changelog .simple-release'), 'the releases');
        const found = [...s.problems, ...(await audit(page)), ...(light ? [...(await unreadable(page)), ...(await violet(page))] : [])];
        assert(!found.length, found.slice(0, 8).join('\n'));
      } finally { await s.close(); }
    });
  }

  await check('Simple mode asks for the picture of a person who has one, by the id they are kept under, and for none of a person who has none', async () => {
    // The generated people have no pictures, so nothing was ever asked for and this held whatever the pages did: one of
    // them is given a picture for as long as the check lasts (what Jellyfin's answer would write: a tag on the person).
    const [face] = sql("select id from users where name = 'maria'").split('\n'), write = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 5000', process.env.QA_DB, q]);
    assert(/^1:[0-9a-f]{32}$/.test(face), `maria is kept as “${face}”`);
    write(`UPDATE users SET image_tag = 'qa-face' WHERE id = '${face}' AND image_tag IS NULL`);
    const without = new Set(sql("select id from users where image_tag is null").split('\n').filter(Boolean));
    assert(without.size && !without.has(face), 'everybody has a picture, or nobody: nothing to tell the two by');
    const lib = sql('select library_id from playbacks where library_id is not null group by library_id order by count(*) desc limit 1');
    const watched = sql("select item_id from playbacks where item_type = 'Movie' group by item_id order by count(distinct user_id) desc limit 1");
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    const asked = [], written = [];
    // Read from the address as it means: the page writes `/api/img/user/1%3A…`, and read as written that is the person "1".
    page.on('request', (r) => { const m = addressOf(r).match(/\/api\/img\/user\/([^/?#]+)/); if (m) { asked.push(m[1]); written.push(new URL(r.url()).pathname); } });
    try {
      for (const path of ['/', `/libraries/${lib}`, `/items/${watched}`, '/users', `/users/${face}`]) {
        await visit(s, path);
        await page.waitForNetworkIdle({ idleTime: 300 }).catch(() => {});
      }
      assert(asked.includes(face), `the picture of somebody who has one was never asked for: ${[...new Set(written)].join(' ') || 'no picture of anybody was'}`);
      const wrong = [...new Set(asked.filter((id) => without.has(id)))];
      eq(wrong, [], 'pictures asked for people without one');
      eq([...new Set(asked.filter((id) => id !== face))], [], 'pictures asked for under an id nobody with a picture has (one without its server is nobody)');
      eq([...new Set(written)], [`/api/img/user/${encodeURIComponent(face)}`], 'the one spelling a person’s picture is asked for in (the browser keeps a picture by its address)');
    } finally { write(`UPDATE users SET image_tag = NULL WHERE id = '${face}' AND image_tag = 'qa-face'`); await s.close(); }
  });

  await check('Simple home: Rank by redraws the cards even when both rankings come back the same', async () => {
    // A span where the user's lists are not empty and rank the same by plays and by time: the case where a view that
    // redraws only on a different answer kept the old measure.
    const kinds = ['series', 'movies', 'music', 'libraries', 'clients'];
    let span = null;
    for (const d of [15, 20, 30, 40, 60, 90, 120, 180]) {
      const both = await Promise.all(kinds.flatMap((k) => [call(`/api/stats/top?days=${d}&kind=${k}&limit=5&sort=plays`, { as: 'user' }), call(`/api/stats/top?days=${d}&kind=${k}&limit=5`, { as: 'user' })]));
      const same = kinds.every((_, i) => JSON.stringify(both[2 * i].json) === JSON.stringify(both[2 * i + 1].json));
      if (same && both.some((r) => r.json.rows.length)) { span = d; break; }
    }
    assert(span, 'no span where the rankings agree: nothing to look at');
    const s = await simpleOpen(process.env.USER_TOKEN, 1440, 900); const { page } = s;
    const columns = () => page.$$eval('#simple-stats .fui-stat-card__column', (c) => c.map((x) => x.textContent));
    try {
      await page.evaluateOnNewDocument(() => { try { localStorage.removeItem('finstats.simpleBy'); } catch {} });
      await visit(s, `/?days=${span}`);
      await until(async () => (await columns()).includes('Plays'), 'the cards by plays');
      for (const b of await page.$$('.fui-segmented__option')) if ((await b.evaluate((e) => e.textContent)) === 'Play Duration') await b.click();
      await until(async () => { const c = await columns(); return c.length && !c.includes('Plays'); }, 'the cards by duration', 3000);
      assert((await columns()).every((c) => c === 'Duration'), `columns: ${await columns()}`);
    } finally { await s.close(); }
  });

  await check('Simple Graphs say what a point is: a week past 120 days, and one month is this month', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    const titles = () => page.$$eval('#simple-graphs .simple-graph__title', (t) => t.map((x) => x.textContent.trim()));
    try {
      await visit(s, '/graphs?days=365');
      await until(async () => (await titles()).length >= 3, 'the charts');
      assert(/^Weekly play count by media type/.test((await titles())[0]), `the first chart: ${(await titles())[0]}`);
      await visit(s, '/graphs?tab=streams&days=365');
      await until(async () => (await titles()).length >= 3, 'the stream charts');
      const t = await titles();
      assert(/^Weekly play count by stream type/.test(t[0]) && /^Weekly concurrent stream count/.test(t[1]), `the stream charts: ${t.slice(0, 2)}`);
      await visit(s, '/graphs?days=30');
      await until(async () => (await titles()).length >= 3, 'the charts');
      assert(/^Daily play count/.test((await titles())[0]), 'thirty days are counted by day');
      await visit(s, '/graphs?tab=totals&months=1');
      await until(async () => (await titles()).length === 1, 'the totals');
      assert(/This month$/.test((await titles())[0]), `one month: ${(await titles())[0]}`);
    } finally { await s.close(); }
  });

  await check('Simple mode: somebody else’s page is not shown to a person who may see only their own, on any tab', async () => {
    const s = await simpleOpen(process.env.USER_TOKEN, 1440, 900); const { page } = s;
    const other = process.env.ADMIN_ID;
    try {
      for (const tab of ['', '?tab=history', '?tab=ips']) {
        await visit(s, `/users/${other}${tab}`);
        await until(() => page.evaluate(() => /not yours to see|No such person/.test(document.querySelector('main')?.innerText || '')), `/users/<someone else>${tab} says it is not theirs`);
        eq(await page.$$('main tbody tr'), [], `/users/<someone else>${tab} lists plays`);
      }
    } finally { await s.close(); }
  });

  await check('Simple mode: a library or person that is not there says so, with nothing to press that cannot help', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      for (const [path, says] of [['/libraries/0123456789abcdef0123456789abcdef', 'No such library'], ['/users/0123456789abcdef0123456789abcdef', 'No such person']]) {
        await visit(s, path);
        await until(() => page.evaluate((w) => (document.querySelector('main')?.innerText || '').includes(w), says), `${path} to say ${says}`);
        const text = await page.$eval('main', (m) => m.innerText);
        assert(!/Couldn’t load this/.test(text), `${path} reads as a failure to load: ${text.slice(0, 120)}`);
        const retry = await page.$$eval('main button', (b) => b.filter((x) => /Try again/.test(x.textContent)).length);
        eq(retry, 0, `${path} offers Try again`);
      }
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
  });

  await check('Simple title’s History tab asks for the title once', async () => {
    const series = sql("select id from items where type = 'Series' order by name limit 1");
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    const asked = [];
    page.on('request', (r) => { if (addressOf(r).includes(`/api/items/${series}`)) asked.push(r.url()); });
    try {
      await visit(s, `/items/${series}?tab=history`);
      await until(() => page.$('#simple-item-history-q'), 'the history');
      await page.waitForNetworkIdle({ idleTime: 300 }).catch(() => {});
      eq(asked.length, 1, `the title was asked for ${asked.length} times`);
    } finally { await s.close(); }
  });

  await check('Simple person and library pages read their figures in one go, not the whole list once per span', async () => {
    const lib = sql('select library_id from playbacks where library_id is not null group by library_id order by count(*) desc limit 1');
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    const asked = [];
    // A whole list per span is what is gone; the warm-up of other pages (Home, the lists) still reads each list once, all time.
    page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) asked.push(u); });
    const figures = () => page.$$eval('#simple-global .fui-stat-figure', (f) => f.map((x) => x.innerText.replace(/\s+/g, ' ').trim()));
    try {
      for (const [path, list, q] of [[`/users/${process.env.ADMIN_ID}`, '/api/users', `user_id=${process.env.ADMIN_ID}`], [`/libraries/${lib}`, '/api/libraries', `library_id=${lib}`]]) {
        asked.length = 0;
        await visit(s, path);
        await until(async () => (await figures()).length === 4, `${path}'s figures`);
        await page.waitForNetworkIdle({ idleTime: 300 }).catch(() => {});
        const perSpan = asked.filter((u) => u.pathname === list && u.searchParams.get('days') !== '0').map((u) => u.search);
        eq(perSpan, [], `${path} read ${list} for a span`);
        const spans = (await call(`/api/stats/spans?${q}`)).json.spans;
        const shown = await figures();
        for (const [i, sp] of spans.entries()) assert(shown[i].includes(sp.plays.toLocaleString('en-US')), `${path}, ${sp.days} days: ${shown[i]} against ${sp.plays} plays`);
      }
    } finally { await s.close(); }
  });

  await check('Simple mode links to no title the library no longer has', async () => {
    // The generated history has no play of a missing title, so the answers are changed on their way in: every last play
    // and every ranked title is said to be gone, and nothing may then link to it.
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    await page.setRequestInterception(true);
    page.on('request', async (r) => {
      const u = new URL(r.url());
      const gone = { '/api/users': (d) => d.users.forEach((x) => { x.last_item_exists = false; }), '/api/libraries': (d) => d.libraries.forEach((x) => { x.last_item_exists = false; }),
        '/api/stats/top': (d) => d.rows.forEach((x) => { x.item_exists = false; }) }[u.pathname];
      if (!gone || r.method() !== 'GET') return r.continue();
      const real = await call(u.pathname + u.search);
      const body = real.json; gone(body);
      r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    try {
      for (const [path, sel] of [['/users', '#simple-users-table tbody'], ['/libraries', '#simple-libraries-table tbody'], ['/', '#simple-stats']]) {
        await visit(s, path);
        await until(() => page.$(`${sel} a`), `${path} drawn`);
        const titles = await page.$$eval(`${sel} a[href^="/items/"]`, (a) => a.map((x) => x.getAttribute('href')));
        if (path === '/') {
          // Home's Recently watched card reads plays, which say for themselves; only the ranked titles were changed.
          const ranked = await page.$$eval('#simple-stats .fui-stat-card', (cards) => cards.filter((c) => /Most (watched|popular|played)/i.test(c.querySelector('.fui-stat-card__title')?.textContent || ''))
            .flatMap((c) => [...c.querySelectorAll('a[href^="/items/"]')].map((a) => a.getAttribute('href'))));
          eq(ranked, [], 'Home links to titles said to be gone');
        } else eq(titles, [], `${path} links to titles said to be gone`);
      }
    } finally { await s.close(); }
  });

  await check('Settings ask nothing a plain user may not read, in either layout', async () => {
    for (const layout of ['simple', 'finstats']) {
      const s = layout === 'simple' ? await simpleOpen(process.env.USER_TOKEN, 1440, 900) : await open(process.env.USER_TOKEN, 1440, 900); const { page } = s;
      const refused = [];
      page.on('response', (r) => { if (r.status() >= 400 && r.url().includes('/api/')) refused.push(`${r.status()} ${new URL(r.url()).pathname}`); });
      try {
        for (const path of ['/settings', '/settings/keys', '/settings/appearance', '/settings/account']) {
          await visit(s, path);
          await page.waitForNetworkIdle({ idleTime: 300 }).catch(() => {});
        }
        eq(refused, [], `${layout}: refused requests`);
      } finally { await s.close(); }
    }
  });

  await check('Simple mode’s bar: the search and the gear are as tall as the sections and light up as they do', async () => {
    for (const light of [false, true]) {
      const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900, { light }); const { page } = s;
      try {
        if (!light) await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
        await visit(s, '/');
        await until(() => page.$('.simple-gear'), 'the gear');
        // What the pointer lights up: its box, and the colour behind it once hovered.
        const lit = async (sel) => {
          const el = await page.$(sel); await el.hover();
          await page.waitForFunction((q) => document.querySelector(q).matches(':hover'), {}, sel);
          await new Promise((r) => setTimeout(r, 250));
          return el.evaluate((e) => { const r = e.getBoundingClientRect(); return { top: Math.round(r.top), height: Math.round(r.height), bg: getComputedStyle(e).backgroundColor, radius: getComputedStyle(e).borderTopLeftRadius }; });
        };
        const link = await lit('.fui-top-bar--solid .fui-top-bar__link:not(.is-active)');
        for (const [name, sel] of [['the gear', '.simple-gear'], ['the search', '.simple-search__open']]) {
          const b = await lit(sel);
          eq([b.top, b.height, b.bg, b.radius], [link.top, link.height, link.bg, link.radius], `${name} against a section, ${light ? 'light' : 'dark'}`);
        }
      } finally { await s.close(); }
    }
  });

  await check('Simple mode wears FinStats’ own colours, in the dark and in the light, never a look of its own', async () => {
    const TOKENS = ['--bg', '--bg-2', '--text', '--text-muted', '--accent', '--border', '--series-1', '--series-2', '--on-accent'];
    const read = (page) => page.evaluate((ks) => { const cs = getComputedStyle(document.documentElement); return Object.fromEntries(ks.map((k) => [k, cs.getPropertyValue(k).trim()])); }, TOKENS);
    for (const light of [false, true]) {
      const plain = await open(process.env.ADMIN_TOKEN, 1440, 900);
      if (light) { await plain.page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]); await plain.page.evaluateOnNewDocument((k) => { try { localStorage.setItem(k, 'light'); } catch {} }, THEME_KEY); }
      let finstats;
      try { await visit(plain, '/'); finstats = await read(plain.page); } finally { await plain.close(); }
      const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900, { light });
      try {
        await visit(s, '/');
        await until(() => s.page.$('.fui-top-bar--solid'), 'the top bar');
        eq(await read(s.page), finstats, `Simple mode's ${light ? 'light' : 'dark'} colours are not FinStats'`);
        const body = await s.page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        assert(!/rgb\(40, 40, 40\)|rgb\(241, 238, 231\)/.test(body), `the page is still on Simple mode's own ground: ${body}`);
      } finally { await s.close(); }
    }
  });

  await check('Simple mode without see_everyone: no Users in the bar', async () => {
    const s = await simpleOpen(process.env.USER_TOKEN, 1440, 900);
    try {
      await visit(s, '/');
      await until(() => s.page.$('.fui-top-bar--solid'), 'the top bar');
      eq(await simpleLinks(s.page), ['/', '/libraries', '/history', '/graphs']);
    } finally { await s.close(); }
  });

  await check('Simple mode on a phone: the sections fold into one menu button', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 390, 800); const { page } = s;
    try {
      await visit(s, '/');
      const btn = await until(() => page.$('.simple-menu-button'), 'the menu button');
      eq(await page.$$eval('.fui-top-bar--solid .fui-top-bar__nav', (n) => n.filter((x) => x.getClientRects().length).length), 0, 'the sections are still laid out in the bar');
      await btn.click();
      const hrefs = await until(() => page.$$eval('.fui-context-menu a[role="menuitem"]', (as) => as.map((a) => a.getAttribute('href'))).then((x) => x.length && x), 'the sections in the menu');
      for (const h of ['/', '/libraries', '/users', '/history', '/graphs']) assert(hrefs.includes(h), `${h} missing from the phone menu: ${hrefs}`);
      const found = [...s.problems, ...(await audit(page))];
      assert(!found.length, found.join('\n'));
    } finally { await s.close(); }
  });

  await check('the layout is this browser’s choice: Appearance switches it, both ways, and another browser keeps FinStats', async () => {
    const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    const other = await open(process.env.ADMIN_TOKEN, 1440, 900);
    try {
      await visit(s, '/settings/appearance');
      const sel = await until(() => page.$('#f-layout'), 'the Layout choice in Appearance');
      eq(await sel.evaluate((e) => [...e.options].map((o) => o.value)), ['finstats', 'simple']);
      eq(await sel.evaluate((e) => e.value), 'finstats', 'FinStats before anybody chose');
      await sel.select('simple');
      await until(() => page.$('html[data-layout="simple"] .fui-top-bar--solid'), 'Simple mode once chosen');
      eq(await page.evaluate((k) => localStorage.getItem(k), LAYOUT_KEY), 'simple', 'kept by the browser');
      await page.reload({ waitUntil: 'networkidle2' });
      await until(() => page.$('.fui-top-bar--solid'), 'Simple mode after a reload');
      await visit(other, '/');
      await until(() => other.page.$('.fui-desktop-nav'), 'FinStats in another browser');
      // And back, from Simple mode's own settings.
      await visit(s, '/settings/appearance');
      await (await until(() => page.$('#f-layout'), 'the Layout choice inside Simple mode')).select('finstats');
      await until(() => page.$('.fui-desktop-nav'), 'FinStats once chosen again');
      eq(await page.evaluate((k) => localStorage.getItem(k), LAYOUT_KEY), null, 'FinStats is nothing stored');
    } finally { await s.close(); await other.close(); }
  });

  const HOME_CARDS = ['watched-series', 'popular-series', 'watched-movies', 'popular-movies', 'watched-music', 'popular-music', 'recently-watched', 'libraries', 'users', 'platforms', 'concurrent'];
  const cardsOf = (page) => page.$$eval('#simple-stats .fui-stat-card', (cs) => cs.filter((c) => c.getClientRects().length).map((c) => c.dataset.card));

  await check('Simple home: Activity draws a card per stream with its details, a clock that runs and a line that sums them up', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await visit(s, '/');
      const cards = await until(() => page.$$('#simple-activity .fui-stream-card').then((c) => c.length && c), 'the stream cards');
      const playing = (await call('/api/now-playing')).json.sessions;
      eq(cards.length, playing.length, 'a card per stream');
      const text = await page.$eval('#simple-activity .fui-stream-card', (c) => c.innerText.toUpperCase());
      for (const w of ['PRODUCT', 'PLAYER', 'QUALITY', 'STREAM', 'CONTAINER', 'VIDEO', 'AUDIO', 'LOCATION', 'BANDWIDTH']) assert(text.includes(w), `a card lacks ${w}`);
      const note = await page.$eval('#simple-activity .simple-head__note', (n) => n.textContent);
      assert(new RegExp(`Streams: ${playing.length} streams?`).test(note) && /Bandwidth/.test(note), `the summary line: ${note}`);
      // Only the ticker moves a clock: a playing stream's time moves on by itself.
      const clock = () => page.$$eval('#simple-activity .fui-stream-card__time', (t) => t.map((x) => x.textContent).join('|'));
      const before = await clock();
      await until(async () => (await clock()) !== before, 'a clock to tick', 4000);
      for (const a of await page.$$eval('#simple-activity .fui-stream-card__title a', (as) => as.map((x) => x.getAttribute('href')))) assert(/^\/items\//.test(a), `a title links to ${a}`);
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
  });

  await check('Simple home: a stream card follows a skip and a conversion running ahead (its ETA and its buffer move), and Live TV is not called a Movie', async () => {
    const real = (await call('/api/now-playing')).json;
    const base = real.sessions[0];
    const film = { ...base, key: 'qa-film', item_type: 'Movie', series_name: null, runtime_s: 7200, position_s: 600, is_paused: false, play_method: 'Transcode',
      transcode: { ...(base.transcode || {}), progress: 0.2, is_video_direct: false, is_audio_direct: false } };
    const tv = { ...base, key: 'qa-tv', item_type: 'TvChannel', item_name: 'QA News', series_name: null, runtime_s: null, position_s: 30, transcode: null, play_method: 'DirectStream' };
    let answer = { ...real, sessions: [film, tv] };
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await page.evaluateOnNewDocument(() => {
        window.WebSocket = function () {
          const fake = new EventTarget();
          Object.assign(fake, { readyState: 0, send() {}, close() {} });
          setTimeout(() => { fake.readyState = 3; const c = new Event('close'); c.code = 1006; fake.onclose?.(c); }, 50);
          return fake;
        };
        window.WebSocket.OPEN = 1;
      });
      await page.setRequestInterception(true);
      page.on('request', (r) => (r.url().includes('/api/now-playing') ? r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) }) : r.continue()));
      await visit(s, '/');
      const card = (key) => page.$eval(`[data-np-key="${key}"]`, (c) => ({ eta: (c.querySelector('.fui-stream-card__when span:not(.fui-stream-card__time)') || {}).textContent || null,
        buffer: (c.querySelector('.fui-stream-card__buffer') || { style: {} }).style.width, sub: c.querySelector('.fui-stream-card__sub').textContent.trim() }));
      const first = await until(() => card('qa-film').catch(() => null), 'the film’s card');
      eq(first.buffer, '20%');
      eq((await card('qa-tv')).sub, 'Live TV', 'a channel is called something it is not');
      answer = { ...real, sessions: [{ ...film, position_s: 3600, transcode: { ...film.transcode, progress: 0.8 } }, tv] };
      await until(async () => (await card('qa-film')).buffer === '80%', 'the buffer to move on', 12000);
      await until(async () => (await card('qa-film')).eta !== first.eta, `the ETA to follow a skip of fifty minutes (still ${first.eta})`, 4000);
    } finally { await s.close(); }
  });

  await check('Simple search: pressing a result keeps the field focused, so the list is still there when the click lands (Safari focuses no link it presses)', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await visit(s, '/');
      await (await until(() => page.$('.simple-search__open'), 'the search button')).click();
      await page.type('.simple-search__field', 'a');
      const row = await until(() => page.$('.simple-search__results .simple-search__row'), 'results');
      const href = await row.evaluate((a) => a.getAttribute('href'));
      const box = await row.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await wait(100);
      eq(await page.evaluate(() => document.activeElement && document.activeElement.className), 'simple-search__field', 'the press took the focus out of the field');
      await page.mouse.up();
      await until(() => new URL(page.url()).pathname === href, 'the result to open');
    } finally { await s.close(); }
  });

  await check('Simple history: Date and Duration sort newest and longest first at the first press, as numbers do everywhere', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await visit(s, '/history');
      for (const key of ['when', 'watched']) {
        await until(() => page.$(`.simple-table th[data-key="${key}"]`), 'the table');
        const asked = page.waitForResponse((r) => r.url().includes('/api/activity?') && r.url().includes(`sort=${key}`));
        await page.$eval(`.simple-table th[data-key="${key}"]`, (th) => (th.querySelector('button') || th).click());
        eq(new URL((await asked).url()).searchParams.get('dir'), 'desc', `${key} opened oldest or shortest first`);
      }
    } finally { await s.close(); }
  });

  await check('Simple mode: a title that is not there says so on both of its tabs', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      for (const route of ['/items/doesnotexist', '/items/doesnotexist?tab=history']) {
        await visit(s, route);
        await until(() => page.evaluate(() => document.querySelector('main').innerText.includes('No such title')), `${route} to say there is no such title`);
      }
    } finally { await s.close(); }
  });

  await check('Simple home: the watch statistics are ranked cards, by play count or duration over the last N days', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      // The demo's history ends on a fixed day (2026-09-19), so a range of the last 30 days empties as the calendar moves on.
      await visit(s, '/?days=3650');
      await until(async () => (await cardsOf(page)).length === HOME_CARDS.length, 'every card', 10000).catch(async (e) => { throw new Error(`${e.message}: ${await cardsOf(page)}`); });
      eq(await cardsOf(page), HOME_CARDS, 'the cards, in their order');
      const shape = await page.$$eval('#simple-stats .fui-stat-card', (cs) => cs.map((c) => ({ id: c.dataset.card, rows: c.querySelectorAll('.fui-stat-card__row').length, column: (c.querySelector('.fui-stat-card__column') || {}).textContent || '' })));
      for (const c of shape) assert(c.rows >= 1 && c.rows <= 5, `${c.id}: ${c.rows} rows`);
      eq(shape.find((c) => c.id === 'watched-movies').column, 'Plays', 'Play Count first');
      eq(shape.find((c) => c.id === 'popular-movies').column, 'Users');
      const asked = [];
      page.on('request', (r) => { if (r.url().includes('/api/stats/top?')) asked.push(r.url()); });
      await (await until(() => page.$$('#simple-stats .fui-segmented__option').then((b) => b[1]), 'Play Duration')).click();
      await until(() => page.$eval('#simple-stats [data-card="watched-movies"] .fui-stat-card__column', (c) => c.textContent === 'Duration'), 'the column to say Duration');
      const days = await page.$('#simple-days');
      await days.evaluate((e) => { e.value = ''; }); await days.type('7'); await days.press('Enter');
      await until(() => new URL(page.url()).searchParams.get('days') === '7', 'days=7 in the address');
      await until(() => asked.some((u) => u.includes('days=7')), 'the cards asked again for 7 days');
      for (const c of await page.$$eval('#simple-stats .fui-stat-card__row a[href]', (as) => as.map((a) => a.getAttribute('href')))) assert(/^\/(items|users|libraries)\//.test(c), `a row links to ${c}`);
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
  });

  await check('Simple home: library statistics and recently added, by kind', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await visit(s, '/');
      const libs = await until(() => page.$$eval('#simple-libraries .fui-stat-card', (cs) => cs.map((c) => c.innerText)).then((x) => x.length && x), 'library cards');
      assert(libs.some((t) => /Episodes/.test(t)) && libs.some((t) => /Tracks/.test(t)), `library cards: ${libs.join(' | ')}`);
      await until(() => page.$('#simple-recent .fui-shelf a[href^="/items/"]'), 'recent posters');
      for (const [label, kind] of [['Movies', 'movies'], ['TV Shows', 'shows'], ['Music', 'music']]) {
        const asked = page.waitForResponse((r) => r.url().includes('/api/library/recent?') && r.url().includes(`kind=${kind}`));
        for (const b of await page.$$('#simple-recent .fui-segmented__option')) if ((await b.evaluate((e) => e.textContent)) === label) await b.click();
        await asked;
      }
    } finally { await s.close(); }
  });

  await check('Simple home without see_everyone: their own numbers, no Most popular and no Most active users', async () => {
    const s = await simpleOpen(process.env.USER_TOKEN, 1440, 900); const { page } = s;
    try {
      await visit(s, '/');
      await until(async () => (await cardsOf(page)).includes('watched-movies'), 'their cards');
      const ids = await cardsOf(page);
      for (const no of ['users', 'popular-movies', 'popular-series', 'popular-music']) assert(!ids.includes(no), `${no} is shown`);
      const users = await page.$$eval('#simple-activity .fui-stream-card__who .simple-who__name', (w) => w.map((x) => x.textContent.trim()));
      const name = sql(`select name from users where id = '${process.env.USER_ID}'`);
      assert(users.every((u) => u === name), `somebody else's stream: ${users}`);
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
  });

  for (const [label, width, height, light] of [['dark, desktop', 1440, 900, false], ['dark, phone', 390, 800, false], ['light, desktop', 1440, 900, true], ['light, phone', 390, 800, true]]) {
    await check(`Simple home, ${label}: nothing unreadable or out of the page, and nothing moving`, async () => {
      const s = await simpleOpen(process.env.ADMIN_TOKEN, width, height, { light }); const { page } = s;
      try {
        await visit(s, '/');
        await until(async () => (await cardsOf(page)).length > 5, 'the cards');
        const found = [...s.problems, ...(await audit(page)), ...(light ? [...(await unreadable(page)), ...(await violet(page))] : [])];
        assert(!found.length, found.slice(0, 8).join('\n'));
        const moving = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').map((a) => a.animationName || a.transitionProperty || 'script'));
        eq(moving, [], 'something moves');
        const lefts = await page.$$eval('#simple-stats .fui-stat-card', (cs) => [...new Set(cs.map((c) => Math.round(c.getBoundingClientRect().left)))]);
        if (width < 800) eq(lefts.length, 1, 'the cards are one column on a phone'); else assert(lefts.length >= 3, `the cards are not a grid: ${lefts}`);
      } finally { await s.close(); }
    });
  }

  const headers = (page) => page.$$eval('#simple-history thead th', (th) => th.map((x) => x.textContent.trim()));
  await check('Simple History: every play in a table, filtered, searched, sorted and paged on the server', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    const asked = [];
    // Only the list's own requests: the prefetcher warms the person's own page while the browser idles, and its
    // /api/activity (theirs, 30 to a page) arriving after a search made the last request look like the search was lost.
    page.on('request', (r) => { const q = new URL(r.url()).searchParams; if (r.url().includes('/api/activity?') && !q.has('user_id') && q.get('per_page') !== '30') asked.push(q); });
    try {
      await visit(s, '/history');
      await until(() => page.$('#simple-history tbody tr'), 'the rows');
      eq(await headers(page), ['Date', 'User', 'IP Address', 'Platform', 'Player', 'Title', 'Started', 'Paused', 'Stopped', 'Duration', '']);
      const total = (await call('/api/activity?days=0&per_page=1')).json.total;
      const foot = await page.$eval('#simple-history .simple-table__count', (f) => f.textContent);
      assert(foot.includes(`of ${total.toLocaleString('en-US')}`), `the count: ${foot} (the API says ${total})`);
      eq(await page.$$eval('#simple-history tbody tr', (r) => r.length), 25, '25 to a page');
      const last = () => asked[asked.length - 1];
      for (const b of await page.$$('#simple-history .fui-segmented__option')) if ((await b.evaluate((e) => e.textContent)) === 'Movies') await b.click();
      await until(() => last() && last().get('type') === 'Movie', 'type=Movie');
      await until(() => page.$$eval('#simple-history tbody tr .simple-kind', (k) => k.length && k.every((x) => x.dataset.type === 'Movie')), 'films only');
      await (await page.$('#simple-history-q')).type('glass');
      await until(() => last() && last().get('q') === 'glass', 'q=glass');
      await until(() => page.$$eval('#simple-history tbody tr', (rs) => rs.length && rs.every((r) => /glass/i.test(r.innerText))), 'only Glasshouse');
      await (await page.$('#simple-history-q')).evaluate((e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
      for (const b of await page.$$('#simple-history thead th button')) if ((await b.evaluate((e) => e.textContent.trim())) === 'Duration') await b.click();
      await until(() => last() && last().get('sort') === 'watched', 'sort=watched');
      await (await until(() => page.$('#simple-history .fui-pagination [aria-label="Next page"], #simple-history .fui-pagination button:last-child'), 'the next page')).click();
      await until(() => last() && last().get('page') === '2', 'page=2');
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
  });

  await check('Simple History without see_everyone: their own plays, no User or IP Address column and no choice of person', async () => {
    const s = await simpleOpen(process.env.USER_TOKEN, 1440, 900); const { page } = s;
    try {
      await visit(s, '/history');
      await until(() => page.$('#simple-history tbody tr'), 'the rows');
      const h = await headers(page);
      assert(!h.includes('User') && !h.includes('IP Address'), `columns: ${h}`);
      eq(await page.$('#simple-history .simple-history__who'), null, 'a choice of person');
      const theirs = Number(sql(`select count(*) from playbacks where user_id = '${process.env.USER_ID}' and deleted_at is null`));
      const foot = await page.$eval('#simple-history .simple-table__count', (f) => f.textContent);
      assert(foot.includes(`of ${theirs.toLocaleString('en-US')}`), `${foot}, and they have ${theirs}`);
    } finally { await s.close(); }
  });

  for (const [label, width, light] of [['dark, phone', 390, false], ['light, desktop', 1440, true]]) {
    await check(`Simple History, ${label}: nothing unreadable or out of the page`, async () => {
      const s = await simpleOpen(process.env.ADMIN_TOKEN, width, 900, { light }); const { page } = s;
      try {
        await visit(s, '/history');
        await until(() => page.$('#simple-history tbody tr'), 'the rows');
        const found = [...s.problems, ...(await audit(page)), ...(light ? [...(await unreadable(page)), ...(await violet(page))] : [])];
        assert(!found.length, found.slice(0, 8).join('\n'));
      } finally { await s.close(); }
    });
  }

  await check('Simple Libraries: every library in a table, what it holds, what was played last and how much', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await visit(s, '/libraries');
      await until(() => page.$('#simple-libraries-table tbody tr'), 'the rows');
      eq(await page.$$eval('#simple-libraries-table thead th', (th) => th.map((x) => x.textContent.trim())),
        ['', 'Library Name', 'Library Type', 'Total Movies / TV Shows / Artists', 'Total Seasons / Albums', 'Total Episodes / Tracks', 'Last Accessed', 'Last Played', 'Total Plays', 'Total Played Duration']);
      const libs = (await call('/api/libraries?days=0')).json.libraries.filter((l) => !l.removed);
      const rows = await page.$$eval('#simple-libraries-table tbody tr', (rs) => rs.map((r) => [...r.cells].map((c) => c.innerText.trim())));
      eq(rows.length, libs.length, 'a row per library');
      const shows = libs.find((l) => l.series_count > 0), row = rows.find((r) => r[1] === shows.name);
      eq([row[3], row[4], row[5], row[8]], [String(shows.series_count), String(shows.season_count), String(shows.episode_count), shows.plays.toLocaleString('en-US')], 'the Shows row');
      assert(row[7].includes(shows.last_series_name || shows.last_item_name), `last played: ${row[7]}`);
      eq(await page.$$eval('#simple-libraries-table tbody tr td:nth-child(2) a', (as) => as.length), libs.length, 'every name a link');
    } finally { await s.close(); }
  });

  await check('Simple library: global stats today, 7 and 30 days and all time, user stats, and its own history', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      const lib = (await call('/api/libraries?days=0')).json.libraries.find((l) => l.series_count > 0);
      await visit(s, `/libraries/${lib.id}`);
      const figures = await until(() => page.$$eval('#simple-global .fui-stat-figure', (f) => f.map((x) => x.innerText.replace(/\s+/g, ' ').trim())).then((x) => x.length === 4 && x), 'four figures');
      eq(await page.$$eval('#simple-global .fui-stat-figure__label', (l) => l.map((x) => x.textContent)), ['Today', 'Last 7 days', 'Last 30 days', 'All time']);
      assert(figures[3].includes(`${lib.plays.toLocaleString('en-US')} plays`), `all time: ${figures[3]} (the API: ${lib.plays})`);
      await until(() => page.$('#simple-user-stats .fui-tile-stat'), 'user stats');
      eq(await page.$eval('.simple-tabs [aria-current="page"]', (a) => a.textContent.trim()), 'Profile');
      const asked = page.waitForRequest((r) => r.url().includes('/api/activity?') && addressOf(r).includes(`library_id=${lib.id}`));
      for (const a of await page.$$('.simple-tabs a')) if ((await a.evaluate((e) => e.textContent.trim())) === 'History') await a.click();
      await asked;
      await until(() => page.$('.simple-panel table tbody tr'), 'the library’s history');
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
    const u = await simpleOpen(process.env.USER_TOKEN, 1440, 900);
    try {
      const lib = (await call('/api/libraries?days=0')).json.libraries.find((l) => l.series_count > 0);
      await visit(u, `/libraries/${lib.id}`);
      await until(() => u.page.$('#simple-global .fui-stat-figure'), 'their figures');
      eq(await u.page.$('#simple-user-stats'), null, 'user stats without see_everyone');
    } finally { await u.close(); }
  });

  for (const [label, width, light] of [['dark, phone', 390, false], ['light, desktop', 1440, true]]) {
    await check(`Simple Libraries and a library, ${label}: nothing unreadable or out of the page`, async () => {
      const s = await simpleOpen(process.env.ADMIN_TOKEN, width, 900, { light }); const { page } = s;
      try {
        const lib = (await call('/api/libraries?days=0')).json.libraries.find((l) => l.series_count > 0);
        for (const [path, ready] of [['/libraries', '#simple-libraries-table tbody tr'], [`/libraries/${lib.id}`, '#simple-global .fui-stat-figure']]) {
          await visit(s, path);
          await until(() => page.$(ready), path);
          const found = [...s.problems, ...(await audit(page)), ...(light ? [...(await unreadable(page)), ...(await violet(page))] : [])];
          assert(!found.length, `${path}: ${found.slice(0, 8).join('\n')}`);
        }
      } finally { await s.close(); }
    });
  }

  await check('Simple Users: everybody in a table, when and where they were last seen, on what, and how much they watched', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await visit(s, '/users');
      await until(() => page.$('#simple-users-table tbody tr'), 'the rows');
      eq(await page.$$eval('#simple-users-table thead th', (th) => th.map((x) => x.textContent.trim())),
        ['', 'User', 'Last Seen', 'Last Known IP', 'Last Platform', 'Last Player', 'Last Played', 'Total Plays', 'Total Played Duration']);
      const users = (await call('/api/users?days=0')).json.users.filter((u) => !u.removed);
      const rows = await page.$$eval('#simple-users-table tbody tr', (rs) => rs.map((r) => [...r.cells].map((c) => c.innerText.trim())));
      eq(rows.length, users.length, 'a row per person');
      const top = users.find((u) => u.plays > 0), row = rows.find((r) => r[1] === top.name);
      eq([row[3], row[4], row[5], row[7]], [top.last_ip || 'n/a', top.last_client, top.last_device, top.plays.toLocaleString('en-US')], `${top.name}'s row`);
    } finally { await s.close(); }
  });

  await check('Simple user: global stats, player stats, history and addresses; somebody without see_everyone has only their own page', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      const me = (await call('/api/users?days=0')).json.users.find((u) => u.id === process.env.USER_ID);
      await visit(s, `/users/${me.id}`);
      await until(() => page.$$eval('#simple-global .fui-stat-figure', (f) => f.length === 4), 'four figures');
      const all = await page.$eval('#simple-global .fui-stat-figure:last-child', (f) => f.innerText.replace(/\s+/g, ' '));
      assert(all.includes(`${me.plays.toLocaleString('en-US')} plays`), `all time: ${all} (the API: ${me.plays})`);
      await until(() => page.$('#simple-player-stats .fui-tile-stat .fui-tile-stat__tile'), 'player stats');
      eq(await page.$$eval('.simple-tabs a', (as) => as.map((a) => a.textContent.trim())), ['Profile', 'History', 'IP Addresses']);
      await visit(s, `/users/${me.id}?tab=ips`);
      await until(() => page.$('#simple-ips tbody tr'), 'their addresses');
      const asked = page.waitForRequest((r) => r.url().includes('/api/activity?') && addressOf(r).includes(`user_id=${me.id}`));
      await visit(s, `/users/${me.id}?tab=history`);
      await asked;
    } finally { await s.close(); }
    const u = await simpleOpen(process.env.USER_TOKEN, 1440, 900); const { page: up } = u;
    try {
      await visit(u, '/users');
      await until(() => new URL(up.url()).pathname === '/', 'Users to send them home');
      await (await until(() => up.$('.simple-gear'), 'the gear')).click();
      const mine = await until(() => up.$$eval('.fui-context-menu a[role="menuitem"]', (as) => as.find((a) => a.textContent.trim() === 'My profile')?.getAttribute('href')), 'My profile in the gear');
      eq(mine, `/users/${process.env.USER_ID}`);
      await visit(u, mine);
      await until(() => up.$$eval('#simple-global .fui-stat-figure', (f) => f.length === 4), 'their own figures');
      eq(await up.$$eval('.simple-tabs a', (as) => as.map((a) => a.textContent.trim())), ['Profile', 'History'], 'no addresses without see_network');
    } finally { await u.close(); }
  });

  for (const [label, width, light] of [['dark, phone', 390, false], ['light, desktop', 1440, true]]) {
    await check(`Simple Users and a user, ${label}: nothing unreadable or out of the page`, async () => {
      const s = await simpleOpen(process.env.ADMIN_TOKEN, width, 900, { light }); const { page } = s;
      try {
        for (const [path, ready] of [['/users', '#simple-users-table tbody tr'], [`/users/${process.env.ADMIN_ID}`, '#simple-player-stats .fui-tile-stat']]) {
          await visit(s, path);
          await until(() => page.$(ready), path);
          const found = [...s.problems, ...(await audit(page)), ...(light ? [...(await unreadable(page)), ...(await violet(page))] : [])];
          assert(!found.length, `${path}: ${found.slice(0, 8).join('\n')}`);
        }
      } finally { await s.close(); }
    });
  }

  await check('Simple title: a show over its art, its facts, cast and genres, its seasons and episodes, and its own history', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      const d = (await call(`/api/items/${series}?days=0`)).json;
      await visit(s, `/items/${series}`);
      eq(await until(() => page.$eval('.simple-hero__title', (t) => t.textContent.trim()), 'the title'), d.item.name);
      const crumbs = await page.$$eval('.fui-breadcrumb a', (as) => as.map((a) => a.getAttribute('href')));
      assert(crumbs.includes(`/libraries/${d.item.library_id}`), `the breadcrumb: ${crumbs}`);
      eq(await page.$$eval('#simple-seasons .fui-media-card', (c) => c.length), d.seasons.length, 'a card per season');
      eq(await page.$$eval('#simple-episodes .simple-episode', (e) => e.length), d.seasons.reduce((n, x) => n + x.episodes.length, 0), 'every episode listed');
      // A season's card jumps to its episodes on the page: no history entry (the router rebuilt the page for a bare
      // #fragment, and Esc then left the title), and every season's list a target of its own.
      const ids = await page.$$eval('#simple-episodes .simple-season', (e) => e.map((x) => x.id));
      eq(new Set(ids).size, ids.length, `season ids: ${ids}`);
      await page.evaluate(() => { window.__samePage = true; });
      const depth = await page.evaluate(() => history.length);
      const last = (await page.$$('#simple-seasons .fui-media-card')).at(-1);
      await last.click();
      await wait(600);
      eq(await page.evaluate(() => [history.length, location.hash, window.__samePage]), [depth, '', true], 'a history entry, a hash or a page rebuilt');
      const seen = await page.$eval(`#${ids.at(-1)}`, (e) => { const r = e.getBoundingClientRect(); return r.top >= -2 && r.top < innerHeight; });
      assert(seen, 'the season the card names was not scrolled to');
      if ((d.people || []).some((x) => x.kind === 'Actor')) assert(await page.$('.simple-hero__cast li'), 'the cast');
      const asked = page.waitForRequest((r) => r.url().includes('/api/activity?') && addressOf(r).includes(`series_id=${series}`));
      await visit(s, `/items/${series}?tab=history`);
      await asked;
      await until(() => page.$('.simple-panel table tbody tr'), 'its history');
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
  });

  await check('Simple mode on a phone: search opens inside the screen, and its results are on it too', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 375, 800); const { page } = s;
    try {
      await visit(s, '/');
      await (await until(() => page.$('.simple-search__open'), 'the search button')).click();
      await page.type('.simple-search__field', 'a');
      await until(() => page.$('.simple-search__results .simple-search__row'), 'results');
      const box = await page.evaluate(() => {
        const r = document.querySelector('.simple-search__results').getBoundingClientRect();
        return { left: Math.round(r.left), right: Math.round(r.right), width: innerWidth, scroll: document.documentElement.scrollWidth };
      });
      assert(box.left >= 0 && box.right <= box.width, `the results run off the screen: ${JSON.stringify(box)}`);
      assert(box.scroll <= box.width, `the page scrolls sideways with search open: ${JSON.stringify(box)}`);
    } finally { await s.close(); }
  });

  await check('Simple mode: the settings finder offers only rows Simple mode draws (no menu, no search, no preset)', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await visit(s, '/settings/appearance');
      await page.waitForSelector('.settings-find');
      for (const word of ['preset', 'sidebar', 'ctrl space']) {
        await page.$eval('.settings-find', (i) => { i.value = ''; });
        await page.type('.settings-find', word);
        await wait(300);
        const hits = await page.$$eval('.settings-hits [role=option]', (els) => els.map((e) => e.textContent));
        eq(hits.filter((t) => /Appearance/.test(t)), [], `“${word}” offers rows Simple mode does not draw`);
      }
      await page.$eval('.settings-find', (i) => { i.value = ''; });
      await page.type('.settings-find', 'layout');
      await until(() => page.$$eval('.settings-hits [role=option]', (els) => els.some((e) => /Layout/.test(e.textContent))), 'Layout is still offered');
    } finally { await s.close(); }
  });

  await check('Simple mode: a page fetched when opened that cannot load says so, as any page that fails does', async () => {
    // A tab left open across an update asks for a module the new version no longer has.
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await page.setRequestInterception(true);
      let gone = true, asked = 0;
      page.on('request', (r) => { const it = /\/assets\/js\/chunks\/licenses-[A-Z0-9]+\.js/.test(r.url()); asked += it; return it && gone ? r.abort() : r.continue(); });
      await visit(s, '/licenses');
      await until(() => page.$eval('main', (m) => /failed to render/.test(m.innerText)), 'a page that says it failed');
      assert(asked, 'the page came with another script: name the one it is in');
      // The menus around it still work; and opened once more, it is asked for once more.
      await page.evaluate(() => document.querySelector('.simple-app a[href="/libraries"]').click());
      await until(() => page.$('main table, main .fui-card'), 'another page');
      gone = false; await page.goBack();
      await until(() => page.$('main .lic-body'), 'the page, opened again once it can be had');
    } finally { await s.close(); }
  });

  await check('Simple title: the History tab of a title that is not there says so, as the profile does', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      await visit(s, '/items/0000000000000000000000000000dead?tab=history');
      await until(() => page.$eval('main', (m) => /No such title/.test(m.innerText)), 'a page that says there is no such title');
    } finally { await s.close(); }
  });

  await check('Simple title: a film’s figures are the history’s', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    try {
      const d = (await call(`/api/items/${movie}?days=0`)).json;
      await visit(s, `/items/${movie}`);
      const all = await until(() => page.$eval('#simple-global .fui-stat-figure', (f) => f.innerText.replace(/\s+/g, ' ')), 'the figures');
      assert(all.includes(`${d.totals.plays.toLocaleString('en-US')} play`), `all time: ${all} (the API: ${d.totals.plays})`);
      eq(await page.$('#simple-seasons'), null, 'a film has no seasons');
    } finally { await s.close(); }
  });

  for (const [label, width, light] of [['dark, phone', 390, false], ['light, desktop', 1440, true]]) {
    await check(`Simple title, ${label}: nothing unreadable or out of the page`, async () => {
      const s = await simpleOpen(process.env.ADMIN_TOKEN, width, 900, { light }); const { page } = s;
      try {
        for (const id of [series, movie]) {
          await visit(s, `/items/${id}`);
          await until(() => page.$('.simple-hero__title'), id);
          const found = [...s.problems, ...(await audit(page)), ...(light ? [...(await unreadable(page)), ...(await violet(page))] : [])];
          assert(!found.length, `${id}: ${found.slice(0, 8).join('\n')}`);
        }
      } finally { await s.close(); }
    });
  }

  await check('Simple Graphs: media type, stream type and play totals, every chart a classic stats page has, by count or duration, for N days or months and several people', async () => {
    const s = await simpleOpen(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s;
    const asked = [];
    page.on('request', (r) => { if (r.url().includes('/api/')) asked.push(decodeURIComponent(r.url().replace(BASE, ''))); });
    const titles = () => page.$$eval('#simple-graphs .simple-graph__name', (t) => t.map((x) => x.textContent.trim()));
    const tab = async (name) => { for (const a of await page.$$('#simple-graphs .simple-tabs a')) if ((await a.evaluate((e) => e.textContent.trim())) === name) await a.click(); };
    const want = async (list, what) => { await until(async () => (await titles()).length === list.length, what); eq(await titles(), list, what); };
    try {
      await visit(s, '/graphs');
      eq(await page.$$eval('#simple-graphs .simple-tabs a', (a) => a.map((x) => x.textContent.trim())), ['Media Type', 'Stream Type', 'Play Totals']);
      await want(['Daily play count by media type', 'Play count by day of week', 'Play count by hour of day', 'Play count by top 10 platforms', 'Play count by top 10 users'], 'Media Type');
      for (const g of ['group=day&by=type', 'group=client&by=type', 'group=user&by=type']) assert(asked.some((u) => u.startsWith('/api/stats/split?') && u.includes(g)), `Media Type does not ask ${g}`);
      assert(await page.$('#simple-graphs .simple-graph__help'), 'no chart says what it shows');
      // A count's axis climbs in whole steps: 0, 3, 5, 8, 10 is 0, 2.5, 5, 7.5, 10 rounded, and two labels may even read the same.
      const axes = await page.$$eval('#simple-graphs .fui-chart svg', (svgs) => svgs.map((g) => [...g.querySelectorAll('.fui-chart__tick[text-anchor="end"]')].map((t) => t.textContent)));
      for (const a of axes) assert(a.every((t) => /^\d[\d,]*$/.test(t)) && new Set(a).size === a.length && a.map((t) => Number(t.replace(/,/g, ''))).every((v, i, all) => !i || v - all[i - 1] === all[1] - all[0]), `an axis in uneven or repeated steps: ${a}`);
      // A kind of media wears FinStats' colour for it on every chart, whatever else is drawn: films the first series colour,
      // episodes the second, music the third.
      const keys = await page.$$eval('#simple-graphs .simple-graph .fui-chart__legend', (ls) => ls.map((l) => [...l.querySelectorAll('li')].map((li) => [li.children[1].textContent, li.firstChild.style.background])));
      const kindColour = { Movies: 'var(--series-1)', TV: 'var(--series-2)', Music: 'var(--series-3)' };
      for (const legend of keys) for (const [name, colour] of legend) if (kindColour[name]) eq(colour, kindColour[name], `${name}'s colour`);
      assert(keys.length >= 4 && keys.every((l) => ['Movies', 'TV', 'Music'].every((k) => l.some(([n]) => n === k))), `a kind left out of a key: ${JSON.stringify(keys)}`);
      for (const b of await page.$$('#simple-graphs .simple-graphs__measure .fui-segmented__option')) if ((await b.evaluate((e) => e.textContent)) === 'Play Duration') await b.click();
      await until(async () => (await titles())[0] === 'Daily play duration by media type', 'the charts in duration');
      await until(() => asked.some((u) => u.includes('group=user') && u.includes('sort=watch')), 'the top 10 ranked by duration');
      await tab('Stream Type');
      await want(['Daily play duration by stream type', 'Daily concurrent stream count by stream type', 'Play duration by source resolution', 'Play duration by stream resolution',
        'Play duration by platform and stream type', 'Play duration by user and stream type'], 'Stream Type');
      assert(asked.some((u) => u.includes('parts=concurrency')), 'Stream Type does not read the peaks');
      await tab('Play Totals');
      await want(['Total play duration by month'], 'Play Totals');
      eq(await page.$eval('#simple-graphs .simple-days', (e) => e.textContent.trim()), 'Lastmonths', 'Play Totals is counted in months');
      const field = await page.$('#simple-graphs-days');
      eq(await field.evaluate((e) => e.value), '12');
      await field.evaluate((e) => { e.value = ''; }); await field.type('3'); await field.press('Enter');
      await until(async () => (await page.$$eval('#simple-graphs .fui-chart__x text, #simple-graphs .fui-chart svg text', (t) => t.length)) > 0 && asked.some((u) => u.includes('group=month') && /days=(5[89]|6\d|7\d|8\d|9[0-2])\b/.test(u)), 'three months asked as their days');
      await tab('Media Type');
      eq(await page.$eval('#simple-graphs .simple-days', (e) => e.textContent.trim()), 'Lastdays', 'the other tabs count days');
      assert(await page.$('#simple-graphs .fui-combobox.is-multi'), 'people are not chosen several at a time');
      assert(!s.problems.length, s.problems.join('\n'));
    } finally { await s.close(); }
  });

  for (const [label, width, light] of [['dark, phone', 390, false], ['light, desktop', 1440, true]]) {
    await check(`Simple Graphs, ${label}: nothing unreadable or out of the page`, async () => {
      const s = await simpleOpen(process.env.ADMIN_TOKEN, width, 900, { light }); const { page } = s;
      try {
        for (const tab of ['', '?tab=streams', '?tab=totals']) {
          await visit(s, `/graphs${tab}`);
          await until(() => page.$$eval('#simple-graphs .fui-chart svg', (c) => c.length >= 1), `/graphs${tab}`);
          const found = [...s.problems, ...(await audit(page)), ...(light ? [...(await unreadable(page)), ...(await violet(page))] : [])];
          assert(!found.length, `/graphs${tab}: ${found.slice(0, 8).join('\n')}`);
        }
      } finally { await s.close(); }
    });
  }

  for (const [label, width, light] of [['dark, desktop', 1440, false], ['dark, phone', 390, false], ['light, desktop', 1440, true]]) {
    await check(`Simple Settings, ${label}: the sections in a list beside the open one, in the layout's look, nothing unreadable`, async () => {
      const s = await simpleOpen(process.env.ADMIN_TOKEN, width, 900, { light }); const { page } = s;
      try {
        for (const path of ['/settings/appearance', '/settings/tasks', '/settings/account']) {
          await visit(s, path);
          await until(() => page.$('.simple-app .fui-sections__body .fui-card'), path);
          eq(await page.$$eval('.fui-desktop-nav, .fui-mobile-nav', (x) => x.length), 0, `${path}: FinStats' menu`);
          const found = [...s.problems, ...(await audit(page)), ...(light ? [...(await unreadable(page)), ...(await violet(page))] : [])];
          assert(!found.length, `${path}: ${found.slice(0, 8).join('\n')}`);
        }
        if (width > 800) {
          const nav = await page.$eval('.simple-app .fui-sections__nav', (n) => getComputedStyle(n).backgroundColor);
          const ground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
          assert(nav !== ground && nav !== 'rgba(0, 0, 0, 0)', `the section list is not a panel: ${nav} on ${ground}`);
        }
      } finally { await s.close(); }
    });
  }

  // Every page, light, and nothing on it unreadable.
  const pool = await Promise.all(Array.from({ length: WORKERS }, () => open(process.env.ADMIN_TOKEN, 1440, 900)));
  for (const s of pool) {
    await s.page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    await s.page.evaluateOnNewDocument((k) => { try { localStorage.setItem(k, 'light'); } catch {} }, THEME_KEY);
  }
  await checkAll(ROUTES.map((route) => ({
    name: `light: ${short(route)}`,
    fn: async (i) => { const s = pool[i]; await visit(s, route); const found = [...s.problems, ...(await unreadable(s.page)), ...(await violet(s.page))]; assert(!found.length, found.slice(0, 8).join('\n')); },
  })), pool.length);
  await Promise.all(pool.map((s) => s.close()));
}

// 2.4.0's bug hunt (2026-12-13): each of these failed on the build before its fix.
at = 2;
{
// These write.
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 5000', process.env.QA_DB, q], { encoding: 'utf8' }).trim();
// ---- helpers the story's journeys share
const slide = (page) => page.evaluate(() => document.querySelector('.st:not(.is-closing)')?.dataset.slide);
async function story(s, route = '/recap?year=2025') {
  await visit(s, route);
  await (await until(() => s.page.$('.rc-play'), 'the Play button')).click();
  await until(() => s.page.$('.st[role="dialog"]'), 'the story'); await wait(400);
}
async function walkTo(page, key) { for (let i = 0; i < 80; i++) { if (await slide(page) === key) return; await page.keyboard.press('ArrowRight'); await wait(30); } throw new Error(`never reached the slide ${key}, at ${await slide(page)}`); }
/** Answer /api/recap with a change made to it, and every theme song with a tone of this server's own, `delay` ms late. */
async function recapWith(page, change = null, { delay = 0, song = false } = {}) {
  const n = 24000, wav = Buffer.alloc(44 + n, 128); wav.write('RIFF', 0); wav.writeUInt32LE(36 + n, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(n, 40);
  await page.evaluateOnNewDocument(() => { window.__audio = []; const A = window.Audio; window.Audio = function () { const a = new A(); window.__audio.push(a); return a; };
    window.__gains = []; const make = AudioContext.prototype.createGain; AudioContext.prototype.createGain = function () { const g = make.call(this); window.__gains.push(g); return g; }; });
  await page.setRequestInterception(true);
  page.on('request', async (r) => {
    const u = r.url();
    if (song && u.includes('/api/theme/')) { await wait(delay); return r.respond({ status: 200, contentType: 'audio/wav', body: wav }).catch(() => {}); }
    if (change && u.includes('/api/recap?')) { const d = await (await fetch(u, { headers: { cookie: r.headers().cookie || `finstats_session=${process.env.ADMIN_TOKEN}` } })).json(); change(d); return r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(d) }); }
    return r.continue();
  });
}

await journey('recap: the story goes with the page under it, by Back, by a name pressed in it and by a session that ends', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800);
  try {
    const { page } = s; await recapWith(page, null, { song: true });
    const gone = async (how, path) => {
      await until(() => page.evaluate((p) => location.pathname === p, path), `${how}: the address ${path}`);
      await until(() => page.evaluate(() => !document.querySelector('.st')), `${how}: the story gone`, 2500);
      eq(await page.evaluate(() => [document.body.style.overflow, window.__audio.at(-1).paused]), ['', true], how);
    };
    await visit(s, '/');
    await page.evaluate(() => document.querySelector('a[href^="/recap"]').click());
    await (await until(() => page.$('.rc-play'), 'the Play button')).click();
    await until(() => page.$('.st'), 'the story'); await walkTo(page, 'showlist');
    await until(() => page.evaluate(() => !window.__audio.at(-1).paused), 'the theme song');
    // Back closes the story and stays; the next one leaves the page. Esc and the cross take the story's step along.
    const still = await page.evaluate(() => document.querySelector('main').firstElementChild && (window.__page = document.querySelector('.rc-play'), true));
    assert(still, 'a page under the story');
    await page.goBack(); await gone('Back', '/recap');
    assert(await page.evaluate(() => window.__page === document.querySelector('.rc-play')), 'the page under it was drawn again');
    await page.goBack(); await until(() => page.evaluate(() => location.pathname === '/'), 'Back from the page');
    await page.evaluate(() => document.querySelector('a[href^="/recap"]').click());
    await (await until(() => page.$('.rc-play'), 'the Play button')).click(); await until(() => page.$('.st'), 'the story'); await wait(300);
    await page.keyboard.press('Escape'); await gone('Esc', '/recap'); await wait(300);
    await page.goBack(); await until(() => page.evaluate(() => location.pathname === '/'), 'one Back after Esc');
    // A tab nobody sees is quiet, and goes on with the same song where it was.
    await story(s); await walkTo(page, 'showlist');
    await until(() => page.evaluate(() => !window.__audio.at(-1).paused), 'the theme song');
    const see = (hidden) => page.evaluate((h) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
    const src = await page.evaluate(() => window.__audio.at(-1).src);
    await see(true); await until(() => page.evaluate(() => window.__audio.at(-1).paused && window.__gains[0].context.state === 'suspended'), 'quiet while hidden');
    await see(false); await until(() => page.evaluate((x) => !window.__audio.at(-1).paused && window.__audio.at(-1).src === x && window.__gains[0].context.state === 'running', src), 'the song again');
    await page.keyboard.press('Escape'); await until(() => page.evaluate(() => !document.querySelector('.st')), 'closed'); await wait(300);
    await story(s); await walkTo(page, 'actor5'); await until(() => page.$('.st-slide.is-in a.st-name'), 'the name');
    const to = await page.$eval('.st-slide.is-in a.st-name', (a) => { a.click(); return a.getAttribute('href'); });
    await gone('a name', to);
    await page.goBack(); await until(() => page.evaluate(() => location.pathname === '/recap'), 'Back from the name'); await wait(400);
    assert(await page.evaluate(() => !document.querySelector('.st')), 'the story came back by itself');
    await page.goForward(); await until(() => page.evaluate((p) => location.pathname === p, to), 'forward again');
    assert(await page.evaluate(() => !document.elementFromPoint(640, 400).closest('.st')), 'the page is not covered');
  } finally { await s.close(); }
  const t = await open(process.env.USER_TOKEN, 1280, 800, null, { harness: true });
  try {
    await story(t);
    const { page } = t;
    await page.evaluate(async () => { const { api } = await import('/assets/js/qa.js'); window.fetch = async () => new Response('{"error":"x"}', { status: 401, headers: { 'content-type': 'application/json' } }); await api.get('/summary').catch(() => {}); });
    await until(() => page.evaluate(() => location.pathname === '/login'), 'the sign-in page');
    await until(() => page.evaluate(() => !document.querySelector('.st')), 'the story gone with the session', 2500);
  } finally { await t.close(); }
});

await journey('users: Last played sorts by the date both ways although somebody never played, who goes last', async () => {
  sql(`INSERT OR IGNORE INTO users(id, name, is_admin, updated_at) VALUES ('${keptOf('fe0000000000000000000000000000fe')}', 'neverplayed', 0, 1)`);
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800);
  try {
    await visit(s, '/users?days=0');
    const col = () => s.page.$$eval('tbody tr', (rows) => rows.map((r) => Date.parse(r.cells[3].querySelector('time')?.getAttribute('datetime')) || null));
    const sorted = () => s.page.evaluate(() => document.querySelectorAll('thead th')[3].getAttribute('aria-sort'));
    const press = async () => { const was = await sorted(); await s.page.evaluate(() => document.querySelectorAll('thead th')[3].querySelector('button').click()); await until(async () => await sorted() !== was, 'the press to sort'); return sorted(); };
    const dates = (await col()).filter(Boolean);
    assert(dates.length < (await col()).length && dates.length > 2, 'somebody has never played');
    const never = Array((await col()).length - dates.length).fill(null);
    eq(await press(), 'descending', 'dates open latest first'); eq(await col(), [...dates.sort((a, b) => b - a), ...never]);
    eq(await press(), 'ascending'); eq(await col(), [...dates.sort((a, b) => a - b), ...never]);
  } finally { await s.close(); }
});

await journey("server: Jellyfin's jobs sort by their last run, never-run last, and stay sorted while the page ticks", async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800);
  try {
    await visit(s, '/server/jobs');
    await until(() => s.page.$('.jobs-table tbody tr'), 'the jobs');
    const col = () => s.page.$$eval('.jobs-table tbody tr', (rows) => rows.map((r) => Date.parse(r.cells[2].querySelector('time')?.getAttribute('datetime')) || null));
    const dates = (await col()).filter(Boolean), never = Array((await col()).length - dates.length).fill(null);
    assert(never.length && dates.length > 1, `the mock has a job that never ran and some that did (${JSON.stringify(await col())})`);
    await s.page.focus('.jobs-table th:nth-child(3) button'); await s.page.keyboard.press('Enter'); await s.page.keyboard.press('Enter');
    // The mock's jobs ran a while before now, whenever it is asked: the order is what is looked at, not the moments.
    const oldestFirst = async (when) => { const got = await col(); eq(got, [...got.filter(Boolean).sort((a, b) => a - b), ...never], when); };
    await oldestFirst('sorted');
    // Two more answers, each drawn: what the page shows is another answer's by then.
    for (let i = 0; i < 2; i++) { await s.page.waitForResponse((r) => r.url().includes('/api/jellyfin/jobs'), { timeout: 12000 }); await wait(150); }
    eq([await s.page.$eval('.jobs-table th:nth-child(3)', (e) => e.getAttribute('aria-sort')), await s.page.evaluate(() => !!document.activeElement.closest('.jobs-table th'))], ['ascending', true], 'after a tick');
    await oldestFirst('after a tick');
  } finally { await s.close(); }
});
await journey('lists: the last row of the last page dealt with, and a page kept past the end, go to the last page there is', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800);
  const now = () => s.page.evaluate(() => ({ page: new URLSearchParams(location.search).get('page'), rows: document.querySelectorAll('#content table.health tbody tr, #content table.trash tbody tr, #content table.events tbody tr').length, empty: !!document.querySelector('#content .fui-empty'), pager: !!document.querySelector('#content .fui-pagination') }));
  const settles = async (want, what) => { let got; try { await until(async () => JSON.stringify(got = await now()) === JSON.stringify(want), what, 5000); } catch { eq(got, want, what); } };
  const { page } = s;
  try {
    // Library health: 26 findings, the one on page 2 set aside.
    sql("INSERT OR REPLACE INTO settings(key, value) VALUES ('health_computed_at', '1765000000')"); sql('DELETE FROM health_findings; DELETE FROM health_dismissed');
    sql("SELECT id FROM items WHERE type = 'Movie' ORDER BY name LIMIT 26").split('\n').forEach((id, i) => sql(`INSERT INTO health_findings VALUES('unidentified:${id}', 'unidentified', '${id}', 'Film ${String(i + 1).padStart(2, '0')}', '{"type":"Movie"}', 'x${i}', NULL, 1765000000)`));
    await visit(s, '/server/health?page=2');
    await settles({ page: '2', rows: 1, empty: false, pager: true }, 'health, page 2');
    await page.click('.health-actions button'); await (await until(() => page.$('.fui-modal form button[type=submit]'), 'the dialog')).click();
    await settles({ page: null, rows: 25, empty: false, pager: false }, 'health, its last row set aside');
    // The trash: 51 plays, the one on page 2 restored.
    sql("UPDATE playbacks SET deleted_at = strftime('%s', 'now') WHERE id IN (SELECT id FROM playbacks WHERE deleted_at IS NULL AND ended_at IS NOT NULL ORDER BY id LIMIT 51)");
    await visit(s, '/activity?days=0&deleted=1&page=2');
    await settles({ page: '2', rows: 1, empty: false, pager: true }, 'trash, page 2');
    await page.click('table.trash tbody tr button');
    await settles({ page: null, rows: 50, empty: false, pager: false }, 'trash, its last row restored');
    // An address kept from a longer list.
    await visit(s, '/server/log?page=99');
    await until(async () => (await now()).rows > 0, 'the last page of the log', 5000).catch(() => {});
    const log = await now(); assert(log.rows > 0 && log.page !== '99' && !log.empty, `the log, page 99: ${JSON.stringify(log)}`);
  } finally { sql('UPDATE playbacks SET deleted_at = NULL'); await s.close(); }
});
await journey('recap: the story names the same biggest month as the page, from the seconds and not from rounded hours', async () => {
  for (const [what, months, route, want] of [
    ['9.6 h and 10.4 h', (m) => { m.forEach((x) => { x.watch_s = 7200; }); m[0].watch_s = 3600 * 9.6; m[5].watch_s = 3600 * 10.4; }, '/recap?year=2025', 'June'],
    ['under half an hour each', (m) => { m.forEach((x) => { x.watch_s = 60; }); m[8].watch_s = 1500; }, '/recap?year=2025', 'September'],
    ['the first month of the last twelve', (m) => { m.forEach((x) => { x.watch_s = 7200; }); m[0].watch_s = 36000; }, '/recap?year=last12', null],
  ]) {
    const s = await open(process.env.ADMIN_TOKEN, 1280, 800);
    try {
      const { page } = s; let first; await recapWith(page, (d) => { months(d.months); first = d.months[0].month; });
      await visit(s, route);
      await page.evaluate(() => { const b = [...document.querySelectorAll('#rc-rhythm .fui-segmented__option')].find((x) => /month/i.test(x.textContent)); b.click(); });
      const month = want || new Intl.DateTimeFormat('en-GB', { month: 'long' }).format(new Date(`${first}-02`)), title = () => page.$eval('#rc-rhythm .rc-title em', (e) => e.textContent);
      await until(async () => await title() === month, `the page to name ${month}`).catch(() => {}); const name = await title();
      eq(name, month, `the page, ${what}`);
      await page.click('.rc-play'); await until(() => page.$('.st'), 'the story'); await walkTo(page, 'month'); await wait(300);
      eq(await page.$eval('.st-slide:last-child .st-big em', (e) => e.textContent), name, `the story, ${what}`);
      assert(!/^0$/.test(await page.$eval('.st-slide:last-child .st-month-val', (e) => e.textContent)), 'the biggest month is not written 0');
    } finally { await s.close(); }
  }
});
// The backdrop's noise had the corners of its grid from fract(sin(x) * 43758.5), which blows the last bit of x up to the whole
// range: some graphics cards round it differently from square to square, and the squares showed.
await journey('recap: the moving backdrop has no edges in it, also where a graphics card rounds differently', async () => {
  const src = (f) => fs.readFileSync(path.join(ROOT, 'ui/src/recap', f), 'utf8');
  const code = src('backdrop.ts'), pack = src('pack.ts'), vert = code.match(/const VERT = `([\s\S]*?)`;/)[1], frag = code.match(/const FRAG = `([\s\S]*?)`;/)[1].replace(/col \+= \(.*0\.05;/, '');
  const at = 'vec2 i = floor(q), f = fract(q);'; assert(frag.includes(at) && pack.includes(at), 'the noise is written another way: look at this check again');
  assert(!/float hash\([^\n]*sin\(/.test(pack), 'the card pack has the old noise');
  const off = frag.replace(at, `${at} i += 3e-7 * (mod(i.x + i.y, 2.0) + 1.0) * max(vec2(1.0), abs(i));`);
  // WebGL in software: the suite's own browser has none.
  const own = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    const page = await own.newPage();
    const edges = (fs) => page.evaluate((vs, fs) => {
      const W = 287, H = 500, c = Object.assign(document.createElement('canvas'), { width: W, height: H }), gl = c.getContext('webgl', { preserveDrawingBuffer: true }); if (!gl) return 'no WebGL';
      const g = gl.createProgram(); for (const [t, x] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const o = gl.createShader(t); gl.shaderSource(o, x); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) return gl.getShaderInfoLog(o); gl.attachShader(g, o); }
      gl.linkProgram(g); gl.useProgram(g); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const l = gl.getAttribLocation(g, 'p'), U = (n) => gl.getUniformLocation(g, n); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(U('res'), W, H); gl.uniform3f(U('stage'), 0.06, 0.06, 0.07); gl.uniform3f(U('a0'), 0.2, 0.8, 0.4); gl.uniform3f(U('a1'), 0.4, 0.3, 1); gl.uniform3f(U('a2'), 0.8, 1, 0.4); gl.uniform1f(U('ma'), 1); gl.uniform1f(U('energy'), 0.3);
      const a = new Uint8Array(W * H * 4); let n = 0, lit = 0;
      for (let t = 0; t < 40; t += 2.3) { gl.uniform1f(U('t'), t); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, a); for (let y = 1; y < H; y++) for (let x = 1; x < W; x++) { const i = (y * W + x) * 4; lit += a[i] > 60; for (let k = 0; k < 3; k++) if (Math.max(Math.abs(a[i + k] - a[i + k - 4]), Math.abs(a[i + k] - a[i + k - W * 4])) > 48) n++; } }
      return { n, lit: lit > 5000 };
    }, vert, fs);
    eq(await edges(frag), { n: 0, lit: true }, 'as it is'); eq(await edges(off), { n: 0, lit: true }, 'rounded differently');
  } finally { await own.close(); }
});
// A frame's time can be before the turn it is in began. With "reduce motion" a turn takes 1 ms, so its curve ran away below
// nothing, never came back, and the slide kept blown-out colours.
await journey('recap: a turn that begins after its frame did does not blow the colours out', async () => {
  const own = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    const page = await own.newPage(); await withHarness(page); await page.goto(`${BASE}/login`, { waitUntil: 'load' });
    const blown = await page.evaluate(async () => {
      const queue = []; window.requestAnimationFrame = (f) => queue.push(f); window.cancelAnimationFrame = () => {};
      const { createBackdrop, createPace } = await import('/assets/js/qa.js');
      const c = document.createElement('canvas'); c.style.cssText = 'position:fixed;inset:0;width:300px;height:500px'; document.body.append(c);
      const get = c.getContext.bind(c); c.getContext = (k, o) => get(k, { ...o, preserveDrawingBuffer: true });
      const bd = createBackdrop(c, { still: true, pace: createPace() }); if (!bd) return 'no WebGL';
      const step = (at) => queue.splice(0).forEach((f) => f(at));
      const t = performance.now(); bd.set('rings', 'violet', {}); step(t - 12); for (let i = 1; i < 6; i++) step(t + i * 16);
      const gl = get('webgl'), a = new Uint8Array(c.width * c.height * 4); gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, a);
      let n = 0; for (let i = 0; i < a.length; i += 4) if ([0, 1, 2].every((k) => a[i + k] === 0 || a[i + k] === 255)) n++;
      return Math.round(100 * n / (a.length / 4));
    });
    eq(blown, 0, 'per cent of the picture in pure colours');
  } finally { await own.close(); }
});
await journey('recap: a device that keeps up gets everything, a slow one less, and one that gains nothing by it everything again', async () => {
  const { createPace } = await load('recap/pace');
  const real = { performance: globalThis.performance, sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage') };
  const run = (ms, kept = {}) => {
    let now = 0;
    Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'sessionStorage', { value: { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = v; } }, configurable: true, writable: true });
    // Everything, less, and the least: told apart by how much of the window the backdrop gets.
    const p = createPace(), level = () => [0.5, 0.34, 0.22].indexOf(p.now.scale); p.ease(); for (let i = 0; i < 400; i++) { now += ms(level()); p.frame(now); } return level();
  };
  let got; try { got = [run(() => 16.7), run(() => 6.9), run(() => 33.3), run((l) => [33, 16.7, 16.7][l]), run((l) => [50, 30, 18][l]), run((l) => [120, 90, 60][l])]; }
  finally { Object.defineProperty(globalThis, 'performance', { value: real.performance, configurable: true, writable: true }); if (real.sessionStorage) Object.defineProperty(globalThis, 'sessionStorage', real.sessionStorage); else delete globalThis.sessionStorage; }
  eq(got, [0, 0, 0, 1, 2, 2], 'levels');
});
// The chart was sized by the window and not by its half of the slide: from 1440 px up its last months lay over the words.
await journey('recap: the biggest month keeps its chart and its words apart, at every width', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800); const { page } = s;
  try {
    for (const year of ['2025', 'last12']) for (const [w, h] of [[900, 700], [1280, 800], [1440, 900], [1920, 1080], [2560, 1440], [390, 800]]) {
      await page.setViewport({ width: w, height: h }); await story(s, `/recap?year=${year}`); await walkTo(page, 'month'); await until(() => page.$('.st-slide.is-in .st-months'), 'the chart'); await wait(500);
      const gap = await page.evaluate(() => { const a = document.querySelector('.st-slide.is-in .st-months').getBoundingClientRect(), b = document.querySelector('.st-slide.is-in .st-words').getBoundingClientRect(); return { px: Math.round(Math.max(b.left - a.right, b.top - a.bottom, a.top - b.bottom)), wide: Math.round(a.width), right: Math.round(a.right) }; });
      assert(gap.px >= 12 && gap.wide >= 240 && gap.right <= w, `${year} at ${w}x${h}: ${JSON.stringify(gap)}`);
    }
  } finally { await s.close(); }
});
await journey('recap: the months under the chart keep to their own, the biggest one named, in every language with long names', async () => {
  for (const lang of ['fi-FI', 'uk-UA', 'ru-RU', 'fr-FR', 'en-GB', 'hi-IN']) for (const [w, h] of [[1280, 800], [390, 800]]) {
    const s = await open(process.env.ADMIN_TOKEN, w, h, lang); const { page } = s;
    try {
      await story(s, '/recap?year=last12'); await walkTo(page, 'month'); await until(() => page.$('.st-slide.is-in .st-months'), 'the chart'); await wait(400);
      const r = await page.evaluate(() => {
        const ms = [...document.querySelectorAll('.st-slide.is-in .st-month')], ink = (e) => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); };
        const names = ms.map((m) => m.querySelector('.st-month-name')).filter((n) => getComputedStyle(n).visibility === 'visible').map(ink), bars = ms.map((m) => m.querySelector('.st-month-bar').getBoundingClientRect());
        return { names: names.length, meet: names.some((n, i) => i && n.left < names[i - 1].right), bars: bars.some((b, i) => i && b.left < bars[i - 1].right + 2), peak: getComputedStyle(document.querySelector('.st-slide.is-in .st-month.is-peak .st-month-name')).visibility };
      });
      assert(r.names >= 6 && !r.meet && !r.bars && r.peak === 'visible', `${lang} at ${w}: ${JSON.stringify(r)}`);
    } finally { await s.close(); }
  }
});
await journey('recap: the story of the last twelve months says so, never the id last12, in the four checked languages', async () => {
  for (const [lang, button, first, strip] of [['en-GB', 'Play your last 12 months', 'The first thing you watched in the last 12 months', 'Last 12 months · #1 actor'], ['en-US', 'Play your last 12 months', 'The first thing you watched in the last 12 months', 'Last 12 months · #1 actor'],
    ['nb-NO', 'Spill av de siste 12 månedene', 'Det første du så de siste 12 månedene', 'Siste 12 måneder · skuespiller #1'], ['nn-NO', 'Spel av dei siste 12 månadene', 'Det første du såg dei siste 12 månadene', 'Siste 12 månader · skodespelar #1']]) {
    const s = await open(process.env.ADMIN_TOKEN, 1280, 800, lang);
    try {
      const { page } = s;
      await page.evaluateOnNewDocument(() => { window.__drawn = []; const f = CanvasRenderingContext2D.prototype.fillText; CanvasRenderingContext2D.prototype.fillText = function (x, ...a) { window.__drawn.push(String(x)); return f.call(this, x, ...a); };
        window.__saved = []; const c = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) window.__saved.push(this.download); else c.call(this); }; });
      await story(s, '/recap?year=last12');
      eq(await page.$eval('.rc-play', (e) => e.textContent.trim()), button, lang);
      const said = { aria: await page.$eval('.st', (e) => e.getAttribute('aria-label')) };
      for (let i = 0; i < 80; i++) {
        const [key, text] = await page.evaluate(() => [document.querySelector('.st').dataset.slide, [...document.querySelectorAll('.st-slide')].at(-1).textContent]);
        said[key] = text; if (key === 'outro') break;
        await page.keyboard.press('ArrowRight'); await wait(40);
      }
      assert(said.outro, 'walked to the end');
      eq(Object.entries(said).filter(([, x]) => x.includes('last12')).map(([k]) => k), [], `${lang}: slides that say last12`);
      assert(said.first.includes(first), `${lang}: ${said.first}`); assert(said.actor1.includes(strip), `${lang}: ${said.actor1.slice(0, 80)}`);
      // A slide takes no press while it comes in: pressed once it is what a pointer there meets.
      await until(() => page.evaluate(() => { const b = document.querySelector('.st-outro .st-pill.is-solid'), r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), 'the last slide in');
      await page.click('.st-outro .st-pill.is-solid'); await until(() => page.evaluate(() => window.__saved.length), 'the picture saved');
      eq(await page.evaluate(() => window.__drawn.filter((x) => x.includes('last12'))), [], `${lang}: drawn on the pack and the picture`);
      eq(await page.evaluate(() => window.__saved), ['finstats-last-12-months.png']);
      eq(s.problems, []);
    } finally { await s.close(); }
  }
});
await journey("recap: an opened actor's busiest month is written in hours, as everything else on the slide, and a show's in plays", async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800);
  try {
    const { page } = s; await recapWith(page, (d) => { d.play.people[0].months = [0, 0, 0, 1877, 60, 0, 0, 0, 0, 0, 0, 0]; d.play.people[1].months = [0, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; d.play.shows[0].months = [0, 0, 26, 0, 0, 0, 0, 0, 0, 0, 0, 3]; });
    await story(s);
    const label = (n) => page.evaluate((i) => { const li = document.querySelectorAll('.st-slide:last-child .st-art .st-list li')[i]; li.querySelector('button').click(); return [li.querySelector('.st-minibars-in').textContent, li.querySelector('.st-minibar.is-peak').title]; }, n);
    await walkTo(page, 'showlist'); await wait(300); eq(await label(0), ['Most in March · 26 plays', 'March: 26 plays']);
    await walkTo(page, 'actorlist'); await wait(300);
    eq(await label(0), ['Most in April · 31 hours', 'April: 31 hours']); eq(await label(1), ['Most in February · 12m', 'February: 12m']);
  } finally { await s.close(); }
});
await journey('entities: a user, a timeline, a library or its titles that cannot load says so under a name, not a grey line for good', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800); const nobody = 'f'.repeat(32); const { page } = s;
  try {
    for (const [route, title] of [[`/users/${nobody}`, 'User'], [`/users/${nobody}/timeline`, 'Timeline'], [`/libraries/${nobody}`, 'Library'], [`/libraries/${nobody}/titles`, 'Library']]) {
      await visit(s, route);
      await until(() => page.$('#content .fui-error, #content [class*=error]'), `${route}: the error`, 5000); await wait(300);
      eq(await page.evaluate(() => [document.querySelector('#content .entity-header .fui-skeleton, #content .fui-page-header .fui-skeleton') ? 'waiting' : 'named', document.querySelector('#content h1')?.textContent, !!document.querySelector('#content .fui-empty')]), ['named', title, false], route);
    }
    // The library comes back: trying again names it.
    const lib = sql('SELECT id FROM libraries ORDER BY name LIMIT 1'); let down = true;
    await page.setRequestInterception(true);
    page.on('request', (r) => (down && addressOf(new URL(r.url()).pathname).startsWith(`/api/libraries/${lib}`) ? r.respond({ status: 500, contentType: 'application/json', body: '{"error":"down"}' }) : r.continue()));
    await visit(s, `/libraries/${lib}/titles`); await until(() => page.$('#content .titles-grid, #content [class*=error] button'), 'the error'); down = false;
    await page.evaluate(() => document.querySelector('#content [class*=error] button').click());
    await until(() => page.$('#content .titles-grid .fui-media-card'), 'the titles after trying again');
  } finally { await s.close(); }
});
await journey('watchlist: a title taken off or put on through the search over the page goes from it and comes to it', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800); const { page } = s;
  try {
    await visit(s, `/users/${ADMIN}/watchlist`);
    const item = sql("SELECT id FROM items WHERE name = 'Harbour Street' AND type = 'Series'");
    await page.evaluate(async (id) => { const l = await (await fetch('/api/me/watchlist')).json(); for (const e of l.entries) await fetch(`/api/me/watchlist/${e.id}`, { method: 'DELETE' }); await fetch('/api/me/watchlist', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ item_id: id }) }); }, item);
    await visit(s, `/users/${ADMIN}/watchlist`); await until(() => page.$('.wl-card'), 'the card');
    const cards = () => page.$$eval('.wl-card span.wl-name, .wl-card a.wl-name', (x) => x.map((e) => e.textContent));
    await page.keyboard.down('Control'); await page.keyboard.press('Space'); await page.keyboard.up('Control'); await until(() => page.evaluate(() => document.activeElement.matches('input')), 'the search');
    await page.keyboard.type('harbour');
    const press = async (was) => { await (await until(() => page.$(`.fui-search .wl-toggle:not([hidden])[aria-pressed="${was}"]`), `the toggle, ${was}`)).click(); };
    await press('true'); await until(async () => !(await cards()).length, 'the page let it go', 4000);
    await press('false'); await until(async () => (await cards()).join() === 'Harbour Street', 'the page got it back', 4000);
  } finally { await s.close(); }
});
await journey('recap: back pressed while the pack deals its card waits for the deal, and every slide shows what it is', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800); const { page } = s;
  try {
    await story(s); await walkTo(page, 'pack'); await wait(700);
    await page.click('.st-pack3d'); await until(() => page.$('.st-fan.is-fanned'), 'the cards fanned', 8000); await wait(1300);
    await page.keyboard.press('ArrowRight'); await wait(200); await page.keyboard.press('ArrowLeft'); await wait(1800);
    const now = () => page.evaluate(() => [document.querySelector('.st').dataset.slide, document.querySelector('.st-slide:last-child .st-rank')?.textContent || null, document.querySelectorAll('.st-slide').length]);
    eq(await now(), ['actor5', '#5', 1]);
    await page.keyboard.press('ArrowRight'); await wait(900); eq(await now(), ['actor4', '#4', 1]);
    await page.keyboard.press('ArrowLeft'); await wait(900); eq(await now(), ['actor5', '#5', 1]);
  } finally { await s.close(); }
});
// ---- what a page says when the server's answer is the unusual one
const pressSaying = (page, words) => until(() => page.evaluate((w) => { const b = [...document.querySelectorAll('main button')].find((x) => x.textContent.trim() === w && !x.disabled); if (b) b.click(); return !!b; }, words), `the button ${words}`);
/** Answer the calls `rules` name: [method, /path/, (real answer, request) => what the page is told, or { status, body }]. */
async function answering(page, rules) {
  await page.setRequestInterception(true);
  page.on('request', async (r) => {
    const u = new URL(r.url()), rule = rules.find(([m, re]) => m === r.method() && re.test(u.pathname + u.search));
    if (!rule) return r.continue();
    const real = r.method() === 'GET' ? await (await fetch(r.url(), { headers: { cookie: `finstats_session=${process.env.ADMIN_TOKEN}` } })).json() : null;
    const a = rule[2](real, r), whole = a && a.status ? a : { status: 200, body: a };
    return r.respond({ status: whole.status, contentType: 'application/json', body: JSON.stringify(whole.body) }).catch(() => {});
  });
}
await journey('notifications: what was sent, what failed and why, what waits, and what nobody listens for', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 900); const { page } = s; const at = Math.floor(Date.now() / 1000) - 600;
  const ev = (id, o) => ({ id, at, kind: 'new_items', label: 'New items', title: `Event ${id}`, body: '', historic: false, deliveries: [], ...o });
  try {
    await answering(page, [['GET', /\/api\/notifications\/history/, () => ({ events: [
      ev(1, { body: '<b>Harbour</b> Street', deliveries: [{ state: 'sent', target: 'Kitchen' }, { state: 'failed', target: 'Hall', error: 'it answered 500' }] }), ev(2, { deliveries: [{ state: 'pending', target: 'Attic' }] }), ev(3), ev(4, { historic: true }), ev(5, { kind: 'a_kind_from_later', label: 'Something newer' })] })]]);
    await visit(s, '/settings/notifications'); await until(() => page.$('td.notify-sent'), 'the list');
    const rows = await page.$$eval('main tr:has(td.notify-sent)', (rs) => rs.map((r) => ({ text: r.innerText, bold: r.querySelectorAll('b').length, marks: [...r.querySelectorAll('.notify-delivery [class*="fui-badge--"]')].map((b) => /good|critical|info/.exec(b.className)[0]) })));
    eq(rows.map((r) => r.marks), [['good', 'critical'], ['info'], [], [], []], 'the mark on each');
    assert(/Kitchen/.test(rows[0].text) && /Hall/.test(rows[0].text) && rows[0].text.includes('it answered 500'), `who, and why not: ${rows[0].text}`);
    assert(rows[0].text.includes('<b>Harbour</b>') && !rows[0].bold, 'a message became markup');
    assert(/Attic/.test(rows[1].text), rows[1].text); assert(rows[2].text.replace(/\s+/g, ' ') !== rows[3].text.replace(/\s+/g, ' ').replace('Event 4', 'Event 3'), 'nobody listening and from before look the same');
    assert(rows[4].text.includes('Something newer'), `a kind this page does not know goes by the server's name: ${rows[4].text}`); eq(s.problems, []);
  } finally { await s.close(); }
});
await journey('notifications: an answer about one field is shown at that field, with the typing kept, and anything else under the form', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 900); const { page } = s; let answer; let sent = 0;
  try {
    await answering(page, [['POST', /\/api\/notifications\/targets$/, () => { sent++; return answer; }]]);
    await visit(s, '/settings/notifications'); await pressSaying(page, 'Add a destination'); await page.waitForSelector('#notify-kind'); await page.select('#notify-kind', 'ntfy');
    const save = () => page.$eval('#notify-name', (e) => e.closest('form').querySelector('button[type="submit"]').click());
    const state = () => page.evaluate(() => ({ wrong: [...document.querySelectorAll('.conn-form [aria-invalid="true"]')].map((e) => e.id), focus: document.activeElement.id, form: document.querySelector('.conn-form').innerText, busy: !!document.querySelector('.conn-form button[type="submit"][aria-busy]') }));
    await save(); await wait(200); eq(sent, 0, 'an empty form was sent'); const empty = await state(); assert(empty.wrong.includes('notify-url') || empty.wrong.includes('notify-topic'), `nothing marked: ${empty.wrong}`); eq(empty.focus, empty.wrong[0], 'the first wrong field has the keyboard');
    await page.type('#notify-name', 'QA kept'); await page.$eval('#notify-url', (e) => { e.value = ''; }); await page.type('#notify-url', 'http://127.0.0.1:9/'); await page.type('#notify-topic', 'qa');
    for (const [field, id] of [['url', 'notify-url'], ['topic', 'notify-topic'], ['secret', 'notify-secret']]) {
      answer = { status: 400, body: { error: `No good, says the server (${field})`, field } }; const n = sent; await save(); await until(() => sent === n + 1, 'sent'); await until(async () => !(await state()).busy && (await state()).form.includes(`(${field})`), `the message about ${field}`);
      const st = await state(); assert(st.wrong.includes(id), `${field} marked ${st.wrong}`); eq(st.focus, id, `${field}: the keyboard`); eq(await page.$eval('#notify-name', (e) => e.value), 'QA kept', 'the typing');
      if (field !== 'secret') { await page.focus(`#${id}`); await page.keyboard.press('End'); await page.keyboard.type('x'); eq((await state()).wrong.includes(id), false, `${field}: still wrong while it is being mended`); } else { await page.type('#notify-secret', 'x'); }
    }
    answer = { status: 503, body: { error: 'Busy just now' } }; await save(); await until(async () => (await state()).form.includes('Busy just now'), 'the message under the form'); eq((await state()).wrong, [], 'no field is to blame');
  } finally { await s.close(); }
});
await journey('security: a place opens with who was there, a failed sign-in with what was tried, and the map says what to do without its database', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1440, 900); const { page } = s; let bare = false, task = { id: 'geoip', state: 'running', message: 'Fetching 12 %' }, posted = 0; const now = Math.floor(Date.now() / 1000);
  const place = { label: 'Sydney, Australia', home: false, latitude: -33.87, longitude: 151.2, plays: 3, sign_ins: 2, addresses: 1, watch_s: 5400, last_seen: now - 3600, users: [{ id: ADMIN, name: 'alice', plays: 2, sign_ins: 2 }, { id: process.env.USER_ID, name: 'bob', plays: 1, sign_ins: 0 }] };
  try {
    await answering(page, [
      ['GET', /\/api\/security\?/, (d) => ({ ...d, places: [{ ...(d.places[0] || {}), ...place }], now_playing: [], failed: [{ label: 'Auckland, New Zealand', latitude: -36.85, longitude: 174.76, attempts: 4, last_at: now - 7200, events: ['<i>root</i> from 192.0.2.7'] }], ...(bare ? { database: null, can_manage: true } : {}) })],
      ['POST', /\/api\/security\/database$/, () => { posted++; return { status: 202, body: {} }; }], ['GET', /\/api\/tasks$/, (d) => ({ ...d, tasks: [...d.tasks.filter((x) => x.id !== 'geoip'), task] })]]);
    await visit(s, '/security?days=0'); await until(() => page.$('.wm-dot'), 'the map'); await page.$eval('.wm-frame', (e) => e.scrollIntoView({ block: 'center' })); await wait(500);
    // The map opens on where people are; a failed sign-in is near enough here to be on it.
    const pick = async (left, name) => { const bs = await Promise.all((await page.$$('.wm-dot')).map((d) => d.boundingBox())); eq(bs.length, 2, 'dots'); const b = bs.sort((a, c) => a.x - c.x)[left ? 0 : 1]; await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await until(() => page.evaluate((n) => document.querySelector('.picked')?.innerText.includes(n), name), `the panel for ${name}`); return page.$eval('.picked', (e) => ({ text: e.innerText.replace(/[\u200b-\u200f\u2060-\u2069]/g, '').replace(/\s+/g, ' '), links: [...e.querySelectorAll('a')].map((a) => a.getAttribute('href')), i: e.querySelectorAll('i').length })); };
    const there = await pick(true, 'Sydney'); assert(/Sydney/.test(there.text) && /3 plays/.test(there.text) && /2 sign-ins/.test(there.text) && /alice/.test(there.text) && /bob 1 play(?! ·)/.test(there.text), there.text); eq(there.links, [`/users/${ADMIN}`, `/users/${process.env.USER_ID}`]);
    const failed = await pick(false, 'Auckland'); assert(/Auckland/.test(failed.text) && /4/.test(failed.text) && failed.text.includes('<i>root</i> from 192.0.2.7') && !failed.i, failed.text); eq(failed.links, ['/server/log?type=AuthenticationFailed']);
    await page.click('.picked-head button'); await until(async () => !(await page.$('.picked')), 'the panel closed'); eq(s.problems, []);
    bare = true; await visit(s, '/security?days=0'); await until(() => page.$('.fui-empty__action button'), 'what to do'); assert(!(await page.$('.wm-frame')), 'a map without places');
    await page.click('.fui-empty__action button'); await until(() => page.evaluate(() => document.querySelector('.fui-empty__action').innerText.includes('12 %')), 'how far it has come', 5000); eq(posted, 1);
    task = { id: 'geoip', state: 'error', error: 'The download stopped half way' }; await until(() => page.evaluate(() => document.querySelector('.fui-empty__action').innerText.includes('stopped half way')), 'why it stopped', 5000); eq(await page.$eval('.fui-empty__action button', (b) => b.hasAttribute('aria-busy') || b.disabled), false, 'can be tried again');
  } finally { await s.close(); }
});
await journey('backups: a file is restored from the page without counting a play twice, a file that is no backup says so, and how many to keep is checked', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 900); const { page } = s; const admin = { Cookie: `finstats_session=${process.env.ADMIN_TOKEN}`, Origin: BASE };
  const dir = fs.mkdtempSync(path.join(process.env.QA_DATA, '..', 'restore-')), count = () => sql("select count(*) || ' ' || coalesce(sum(duration_s), 0) from playbacks where active = 0");
  const keepWas = (await (await fetch(`${BASE}/api/settings`, { headers: admin })).json()).backup_keep;
  try {
    await visit(s, '/settings/backups'); const rows = () => page.$$eval('table.backups:not(.backups-deleted) tbody tr a[download]', (a) => a.map((x) => x.getAttribute('href'))).catch(() => []);
    const had = (await rows()).length; await pressSaying(page, 'Back up now'); await until(async () => (await rows()).length === had + 1, 'a backup', 20000);
    const good = path.join(dir, 'backup.jsonl.gz'); fs.writeFileSync(good, Buffer.from(await (await fetch(`${BASE}${(await rows())[0]}`, { headers: admin })).arrayBuffer()));
    const was = count(), text = () => page.$eval('#restore', (e) => e.innerText);
    await (await page.$('#restore-file')).uploadFile(good); await until(async () => /\b0 plays\b|skipped|already/i.test(await text()), 'what the restore did', 30000); eq(count(), was, 'plays and seconds after restoring what is already there');
    const bad = path.join(dir, 'holiday.jsonl'); fs.writeFileSync(bad, 'not a backup\n'); await (await page.$('#restore-file')).uploadFile(bad); await until(() => page.evaluate(() => !!document.querySelector('main .fui-inline-error, main [id$="-err"]')), 'that it is no backup', 15000); eq(count(), was, 'a bad file changed the history');
    const puts = []; page.on('request', (r) => { if (r.method() === 'PUT' && r.url().endsWith('/api/settings')) puts.push(r.postData()); });
    for (const v of ['0', '101', 'ten', '2.5']) { await page.$eval('#f-backup-keep', (e) => { e.value = ''; }); await page.type('#f-backup-keep', v); await page.$eval('#f-backup-keep', (e) => e.closest('form').requestSubmit()); await until(() => page.$('#bk-e'), `${v} refused`); }
    eq(puts, [], 'the page sent a number it should have refused itself');
    eq((await (await fetch(`${BASE}/api/settings`, { headers: admin })).json()).backup_keep, keepWas, 'a wrong number was saved');
    await page.$eval('#f-backup-keep', (e) => { e.value = ''; }); await page.type('#f-backup-keep', '9'); await page.$eval('#f-backup-keep', (e) => e.closest('form').requestSubmit()); await until(async () => (await (await fetch(`${BASE}/api/settings`, { headers: admin })).json()).backup_keep === 9, 'saved'); assert(!(await page.$('#bk-e')), 'the old fault is still shown');
  } finally { await fetch(`${BASE}/api/settings`, { method: 'PUT', headers: { ...admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ backup_keep: keepWas }) }); fs.rmSync(dir, { recursive: true, force: true }); await s.close(); }
});
// ---- the story as a device with WebGL shows it. The checks above ran where there is none, so the stand-ins for the pack and
// the cube were all that was ever seen.
/** What is sent to the graphics card by name (`__gl.uTear` is how far the pack is cut, at every frame), and the contexts made. */
const watchGl = (page) => page.evaluateOnNewDocument(() => {
  const seen = window.__gl = {}, P = WebGLRenderingContext.prototype, names = new WeakMap(); window.__contexts = []; window.__draws = 0;
  const loc = P.getUniformLocation; P.getUniformLocation = function (p, n) { const l = loc.call(this, p, n); if (l) names.set(l, n); return l; };
  const one = P.uniform1f; P.uniform1f = function (l, v) { if (l && names.has(l)) (seen[names.get(l)] ||= []).push(v); return one.call(this, l, v); };
  for (const d of ['drawArrays', 'drawElements']) { const f = P[d]; P[d] = function (...a) { window.__draws++; return f.apply(this, a); }; }
  const get = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (k, ...a) { const c = get.call(this, k, ...a); if (c && /^webgl/.test(k) && !window.__contexts.includes(c)) window.__contexts.push(c); return c; };
});
const glStory = async (s) => { const warned = []; s.page.on('console', (m) => { if (/story (backdrop|pack|cube)|WebGL/i.test(m.text())) warned.push(m.text()); }); await watchGl(s.page); return warned; };
const packBox = (page) => page.$eval('.st-slide.is-in .st-pack3d', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
const torn = (page) => page.evaluate(() => (window.__gl.uTear || []).at(-1));
const toPack = async (s) => { await story(s); await walkTo(s.page, 'pack'); await until(() => s.page.$('.st-slide.is-in canvas.st-pack-canvas'), 'the 3D pack'); await until(async () => (await torn(s.page)) !== undefined, 'the pack drawn'); await wait(700); };
await journey('recap, with WebGL: the pack is torn by a finger, seals again when let go early, and opens when pulled most of the way', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 900, 800, null, { gl: true }); const { page } = s; const warned = await glStory(s);
  try {
    await toPack(s); const b = await packBox(page), y = b.y + b.h * 0.12, full = b.w * 0.55, x = b.x + b.w * 0.15;
    const drag = async (k) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + full * k, y, { steps: 8 }); };
    await drag(0.5); await until(async () => { const t = await torn(page); return t > 0.4 && t < 0.6; }, 'cut half way, as far as the finger went');
    await page.mouse.up(); await until(async () => (await torn(page)) < 0.02, 'sealed again');
    eq(await page.$eval('.st-slide.is-in .st-fan', (e) => e.className), 'st-fan', 'and nothing came out'); eq(await slide(page), 'pack', 'the drag turned the slide');
    await drag(0.9); await until(() => page.$('.st-fan.is-fanned'), 'the cards out', 8000); await page.mouse.up();
    eq(await slide(page), 'pack', 'letting go after it opened turned the slide');
    await wait(1300); await page.keyboard.press('ArrowRight'); await until(async () => (await slide(page)) === 'actor5', 'the front card dealt', 6000);
    eq([warned, s.problems], [[], []]);
  } finally { await s.close(); }
});
await journey('recap, with WebGL: the pack opens by a tap and by Enter, once, and the tear only ever goes forward', async () => {
  for (const how of ['tap', 'Enter']) {
    const s = await open(process.env.ADMIN_TOKEN, 900, 800, null, { gl: true }); const { page } = s; const warned = await glStory(s);
    try {
      await toPack(s); const b = await packBox(page); await page.evaluate(() => { window.__gl.uTear.length = 0; window.__gl.uGone.length = 0; });
      if (how === 'tap') { await page.mouse.click(b.x + b.w / 2, b.y + b.h / 2); await page.mouse.click(b.x + b.w / 2, b.y + b.h / 2); }
      else { await page.focus('.st-slide.is-in .st-pack3d'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); }
      await until(() => page.$('.st-fan.is-fanned'), `${how}: the cards out`, 8000);
      const tears = await page.evaluate(() => window.__gl.uTear); assert(tears.length > 3, `${how}: it opened without a tear: ${tears.length} frames`);
      assert(tears.every((t, i) => t >= -0.001 && t <= 1.001 && (!i || t >= tears[i - 1] - 0.001)), `${how}: the tear went back or out of range: ${tears.map((t) => t.toFixed(2)).join(' ')}`);
      const cut = await page.evaluate(() => window.__gl.uTear[window.__gl.uGone.findIndex((g) => g > 0)]); assert(cut > 0.95, `${how}: the strip flew off with the seal cut to ${cut}`);
      eq([await slide(page), warned, s.problems], ['pack', [], []], how);
    } finally { await s.close(); }
  }
});
// A frame's time can be before the tap that asked for it (the tap is told within the frame). With "reduce motion" the tear takes
// 1 ms, so its curve ran thousands of packs to the left for a frame, as the backdrop's turn once did.
await journey('recap, with WebGL: a tear that begins after its frame did stays on the pack, also with "reduce motion"', async () => {
  for (const reducedMotion of [false, true]) {
    const s = await open(process.env.ADMIN_TOKEN, 900, 800, null, { gl: true, harness: true }); const { page } = s;
    try {
      await watchGl(page); await visit(s, '/');
      const tears = await page.evaluate(async (reducedMotion) => {
        const { createPack, createPace } = await import('/assets/js/qa.js');
        const queue = []; window.requestAnimationFrame = (f) => queue.push(f); window.cancelAnimationFrame = () => {};
        const c = document.createElement('canvas'); c.style.cssText = 'position:fixed;inset:0;width:300px;height:400px'; document.body.append(c);
        let opened = 0; const pack = createPack(c, { print: { band: 'a', title: 'b', foot: 'c' }, still: reducedMotion, pace: createPace(), onOpen: () => { opened++; } }); if (!pack) return 'no WebGL';
        const step = (at) => queue.splice(0).forEach((f) => f(at));
        step(performance.now()); window.__gl.uTear.length = 0; pack.unzip(1300); const t = performance.now(); step(t - 12);
        for (let i = 1; i < 110; i++) step(t + i * 16);
        const got = window.__gl.uTear.slice(); pack.destroy(); return { low: Math.min(...got), high: Math.max(...got), opened };
      }, reducedMotion);
      assert(tears.low >= -0.001 && tears.high <= 1.001, `reduce motion ${reducedMotion}: the tear ran to ${JSON.stringify(tears)}`); eq(tears.opened, 1, 'opened once');
    } finally { await s.close(); }
  }
});
await journey('recap, with WebGL: the whole story draws its backdrop, its cube and its pack, and lets go of all of them when it closes', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 900, 800, null, { gl: true }); const { page } = s; const warned = await glStory(s);
  try {
    await story(s); assert(!(await page.$('.st.no-gl')), 'the story says it has no WebGL');
    const seen = [];
    for (let i = 0; i < 80; i++) {
      const at = await slide(page); if (seen.at(-1) !== at) seen.push(at); if (at === 'outro') break;
      if (at === 'persona') {
        await until(() => page.$('.st-slide.is-in canvas.st-cube-canvas'), 'the cube'); assert(!(await page.$('.st-cube')), 'the stand-in beside it');
        await until(() => page.$('.st-slide.is-in .st-words:not(.is-later) .st-big em, .st-slide.is-in .st-words:not(.is-later):not(.is-gone)'), 'what the cube said', 6000);
        const lit = await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => { const c = document.querySelector('.st-cube-canvas'), k = document.createElement('canvas'); k.width = c.width; k.height = c.height; const g = k.getContext('2d'); g.drawImage(c, 0, 0); const a = g.getImageData(0, 0, k.width, k.height).data; let n = 0; for (let j = 3; j < a.length; j += 4) n += a[j] > 200; ok(n / (a.length / 4)); })));
        assert(lit > 0.08 && lit < 0.95, `the cube fills ${Math.round(lit * 100)} % of its canvas`);
      }
      await page.keyboard.press('ArrowRight'); await wait(250);
    }
    for (const k of ['intro', 'persona', 'pack', 'outro']) assert(seen.includes(k), `never showed ${k}: ${seen.join(' ')}`);
    const alive = () => page.evaluate(() => window.__contexts.map((c) => c.isContextLost()));
    await wait(900); eq((await alive()).filter((l) => !l).length, 1, 'contexts alive on the last slide: the backdrop alone');
    const draws = () => page.evaluate(() => window.__draws); const was = await draws(); await wait(400); assert((await draws()) > was, 'the backdrop stands still');
    await page.keyboard.press('Escape'); await until(async () => !(await page.$('.st')), 'closed'); await wait(300);
    assert((await alive()).every(Boolean), 'a closed story keeps the graphics card'); const end = await draws(); await wait(500); eq(await draws(), end, 'and goes on drawing');
    eq([warned, s.problems], [[], []]);
  } finally { await s.close(); }
});
await journey('recap: a slide that wants the pad has it, although the theme song of the slide before arrives after', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800, null, { harness: true }); const { page } = s;
  try {
    // The story's own sound, by itself: the song asked for, the slide left 60 ms before it comes, which is inside the fade.
    await recapWith(page, null, { song: true, delay: 300 }); await visit(s, '/');
    const heard = await page.evaluate(async () => {
      const { createSound } = await import('/assets/js/qa.js'); const w = (ms) => new Promise((r) => setTimeout(r, ms));
      const sound = createSound(); const pad = window.__gains[2], audio = window.__audio.at(-1);
      // Ids as the API gives them: the sound asks for the song of nothing else (`isJellyfinId`).
      sound.set({ id: '1:' + 'a'.repeat(32) }); await w(240); sound.set(null); await w(2500);
      const left = { song: !audio.paused, pad: pad.gain.value > 0.3 };
      sound.set({ id: '1:' + 'b'.repeat(32) }); await w(2500);
      const wanted = { song: !audio.paused, pad: pad.gain.value > 0.3 }; sound.destroy(); return [left, wanted];
    });
    eq(heard, [{ song: false, pad: true }, { song: true, pad: false }]);
  } finally { await s.close(); }
});
await journey('recap: the story holds the keyboard: Tab stays in it, Ctrl+Space opens no search under it, and the page has both back after', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800); const { page } = s;
  try {
    await story(s);
    const outside = [];
    for (let i = 0; i < 14; i++) { await page.keyboard.press('Tab'); const at = await page.evaluate(() => (document.activeElement === document.body || document.activeElement.closest('.st') ? null : document.activeElement.outerHTML.slice(0, 80))); if (at) outside.push(at); }
    eq(outside, [], 'focused behind the story');
    const searching = () => page.evaluate(() => !!document.querySelector('.fui-search input'));
    const chord = async () => { await page.keyboard.down('Control'); await page.keyboard.press('Space'); await page.keyboard.up('Control'); await wait(500); };
    const at = await slide(page); await chord(); eq([await searching(), await slide(page)], [false, at], 'Ctrl+Space in the story');
    await page.keyboard.press('Escape'); await until(() => page.evaluate(() => !document.querySelector('.st')), 'the story closed');
    eq(await page.evaluate(() => [document.querySelectorAll('[inert]').length, document.activeElement.className.includes('rc-play')]), [0, true], 'the page back, the focus on its button');
    await chord(); eq(await searching(), true, 'Ctrl+Space on the page');
  } finally { await s.close(); }
});
/** Answer one address of the API with a change made to what the server said. */
async function answerWith(page, path, change) {
  await page.setRequestInterception(true);
  page.on('request', async (r) => { if (new URL(r.url()).pathname !== path) return r.continue(); const d = await (await fetch(r.url(), { headers: { cookie: `finstats_session=${process.env.ADMIN_TOKEN}` } })).json(); change(d); return r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(d) }); });
}
await journey('playback: the place people rewind to sorts by time, an hour after a minute', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800); const { page } = s;
  try {
    await answerWith(page, '/api/stats/files', (d) => { d.rewound = [3550, 3723, 300, null].map((hot_s, i) => ({ id: madeUp(String(i).repeat(32)), name: `Film ${i}`, series_name: null, plays: 4, rewinds: 4, per_play: 1, hot_s })); });
    await visit(s, '/playback?days=0');
    const col = () => page.evaluate(() => { const table = [...document.querySelectorAll('#content table')].find((t) => /Film 0/.test(t.textContent)); return [table.querySelectorAll('th')[4].getAttribute('aria-sort'), [...table.tBodies[0].rows].map((r) => r.cells[4].textContent)]; });
    const press = () => page.evaluate(() => [...document.querySelectorAll('#content table')].find((t) => /Film 0/.test(t.textContent)).querySelectorAll('th')[4].querySelector('button').click());
    await until(async () => (await col())[1].length === 4, 'the table');
    await press(); eq(await col(), ['descending', ['1:02:03', '59:10', '5:00', '–']]);
    await press(); eq(await col(), ['ascending', ['5:00', '59:10', '1:02:03', '–']]);
  } finally { await s.close(); }
});
await journey("pipeline: a chart's table says the hours and the gigabytes the chart does, with their decimal", async () => {
  for (const [lang, route, path, change, want] of [
    ['en-GB', '/pipeline?tab=requests', '/api/requests/summary', (d) => { d.trend = [{ month: '2026-09', median_s: 1440, arrived: 3 }, { month: '2026-10', median_s: 9360, arrived: 2 }]; }, ['2.6', '0.4']],
    ['nb-NO', '/pipeline?tab=downloads', '/api/downloads/history', (d) => { d.totals = { imported: 2, failed: 0, grabbed: 2, size_bytes: 3e9 }; d.daily = [{ day: '2026-10-01', size_bytes: 4e8 }, { day: '2026-10-02', size_bytes: 2.6e9 }]; }, ['2,6', '0,4']],
  ]) {
    const s = await open(process.env.ADMIN_TOKEN, 1280, 800, lang); const { page } = s;
    try {
      await answerWith(page, path, change); await visit(s, route);
      const card = await until(() => page.evaluateHandle(() => [...document.querySelectorAll('#content .fui-card')].find((c) => c.querySelector('.chart .chart-plot'))).then((h) => h.asElement()), 'the chart');
      await card.evaluate((c) => [...c.querySelectorAll('button')].find((b) => /table|tabell/i.test(b.textContent + b.title + b.getAttribute('aria-label'))).click());
      await until(() => card.$('table tbody tr'), 'its table');
      eq(await card.$$eval('table tbody tr', (rows) => rows.map((r) => r.cells[1].textContent)), want, route);
    } finally { await s.close(); }
  }
});
await journey('recap: the volume lets go of a touch the browser cancels', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 390, 844); const { page } = s;
  try {
    await story(s); const V = '.st .st-vol [role="slider"]'; await until(() => page.$(V), 'the volume');
    const r = await page.$eval('.st .fui-slider__track', (e) => { const b = e.getBoundingClientRect(); return { x: b.left, y: b.top + b.height / 2, w: b.width }; });
    const c = await page.createCDPSession(); const touch = (type, at) => c.send('Input.dispatchTouchEvent', { type, touchPoints: at == null ? [] : [{ x: r.x + r.w * at, y: r.y }] });
    const now = () => page.$eval(V, (e) => Number(e.getAttribute('aria-valuenow')));
    await touch('touchStart', 0.5); await touch('touchMove', 0.6); await touch('touchCancel'); await wait(100);
    const left = await now(); await page.mouse.move(r.x + r.w * 0.1, r.y); await page.mouse.move(r.x + r.w * 0.15, r.y); await wait(100);
    eq(await now(), left, 'after a mouse only passed over it');
  } finally { await s.close(); }
});
await journey('tasks: two triggers removed before the first is saved are both gone', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800); const { page } = s;
  try {
    await visit(s, '/');
    await page.evaluate(() => fetch('/api/tasks/sync_changes/triggers', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ triggers: [{ type: 'interval', every_s: 3600 }, { type: 'daily', at_min: 180 }, { type: 'startup' }] }) }));
    await visit(s, '/settings/tasks/sync_changes'); await until(() => page.$('.trigger-remove'), 'the triggers');
    const c = await page.createCDPSession(); await c.send('Network.emulateNetworkConditions', { offline: false, latency: 300, downloadThroughput: -1, uploadThroughput: -1 });
    const saved = () => page.evaluate(async () => (await (await fetch('/api/tasks')).json()).tasks.find((t) => t.id === 'sync_changes').triggers.map((t) => t.type));
    await page.evaluate(() => document.querySelectorAll('.trigger-remove')[0].click()); await wait(150);
    await page.evaluate(() => document.querySelectorAll('.trigger-remove')[1].click()); await wait(3000);
    eq([await saved(), await page.$$eval('.trigger-what', (x) => x.length)], [['startup'], 1]);
    await page.evaluate(() => [...document.querySelectorAll('.task-actions button')].at(-1).click());
    await until(async () => (await saved()).join() !== 'startup', 'the defaults back'); await wait(1000);
  } finally { await s.close(); }
});
// The row goes with the answer, and the focus with it to the top of the page: every next one a whole page of Tabs away.
await journey('a finding dismissed with the keyboard leaves the focus in the list, on the one that took its place, down to the last', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800); const { page } = s, done = [];
  // By its link: a picture that is not there writes its letters beside it once that is known.
  const rows = () => page.$$eval('#content tbody tr', (r) => r.map((x) => [...x.cells[0].querySelectorAll('a')].at(-1).textContent.trim()));
  const at = () => page.evaluate(() => { const e = document.activeElement, row = e.closest('tbody tr'); return [e.tagName, e.textContent.trim(), row ? [...row.parentElement.rows].indexOf(row) : -1]; });
  try {
    page.on('request', (r) => { if (r.url().includes('/library/health/dismiss')) done.push(JSON.parse(r.postData()).key); });
    await visit(s, '/server/health?kind=unidentified'); await until(async () => (await rows()).length > 2, 'findings of one kind');
    const opened = await rows();
    // The second of them, then the one that came in its place.
    await page.evaluate(() => [...document.querySelectorAll('#content tbody tr')][1].querySelector('td:last-child button').focus());
    await page.keyboard.press('Tab'); await page.keyboard.down('Shift'); await page.keyboard.press('Tab'); await page.keyboard.up('Shift');   // a focus that shows, as a keyboard's does
    const was = await at(); eq(was[2], 1, 'the button of the second row');
    for (const n of [1, 2]) {
      await page.keyboard.press('Enter'); await until(() => page.$('#health-note'), 'the dialog');
      await wait(150); await page.keyboard.press('Enter');
      const left = [opened[0], ...opened.slice(n + 1)];   // and as many from the page after it
      await until(async () => (await rows()).slice(0, left.length).join() === left.join() && !(await page.$('#health-note')), 'the finding gone, and the dialog').catch(async (e) => { throw new Error(`${e.message}: ${(await rows()).slice(0, 5).join(' | ')} instead of ${left.slice(0, 5).join(' | ')}; ${await page.evaluate(() => document.querySelector('.fui-modal')?.innerText ?? 'no dialog')}`); });
      eq(await at(), was, `after ${n} dismissed`);
    }
    eq(s.problems, []);
  } finally { for (const key of done) await call('/api/library/health/undismiss', { method: 'POST', body: { key } }); await s.close(); }
});
// What a page started ends late: an answer, an observer, an effect of the last drawing, each with nothing left to draw on.
await journey('seventy pages opened one on another, each left before it is done, leave no error behind, in both layouts', async () => {
  for (const simple of [false, true]) {
    const s = await open(process.env.ADMIN_TOKEN, 1280, 800); const { page } = s;
    try {
      if (simple) await page.evaluateOnNewDocument(() => { try { localStorage.setItem('finstats.layout', 'simple'); } catch { /* none */ } });
      await visit(s, '/');
      const pages = simple ? ['/history', '/graphs', '/libraries', `/users/${ADMIN}`, `/items/${series}`, '/users', '/settings/tasks', '/changelog', `/libraries/${library}`, '/']
        : ['/activity?days=0', '/recap?year=2025', '/libraries', `/users/${ADMIN}`, '/security?days=0', '/server/jobs', `/items/${series}`, '/pipeline?tab=requests', '/settings/keys', '/together?days=0', '/people', '/changelog', '/playback?days=0', '/'];
      for (let i = 0; i < 70; i++) {
        await page.evaluate((to) => { const a = document.createElement('a'); a.href = to; document.body.append(a); a.click(); a.remove(); }, pages[i % pages.length]);
        await wait([0, 15, 60, 140][i % 4]);   // before its answer, with it, and as it is drawn
      }
      await page.goBack(); await page.waitForNetworkIdle({ idleTime: 500, timeout: 20000 }).catch(() => {});
      eq(s.problems, [], simple ? 'Simple mode' : 'FinStats');
      assert(await page.$eval('main', (m) => m.innerText.trim().length > 20), 'the last page is drawn');
    } finally { await s.close(); }
  }
});
await journey('filters: one used with the keyboard keeps the focus when the answer draws it again, and so do sort headers', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800); const { page } = s;
  const focused = () => page.evaluate(() => { const e = document.activeElement; return [e.tagName, (e.getAttribute('aria-label') || e.textContent).trim().replace(/ \(.*\)$/, '')]; });
  const start = (sel, i = 0) => page.evaluate((q, n) => { const e = document.querySelectorAll(q)[n]; e.focus(); return [e.tagName, (e.getAttribute('aria-label') || e.textContent).trim().replace(/ \(.*\)$/, '')]; }, sel, i);
  const kept = async (what, sel, i, key = 'Enter', want = null) => {
    await until(() => page.evaluate((q, n) => document.querySelectorAll(q).length > n, sel, i), `${what}: ${sel}`); await page.keyboard.press('Tab');
    const was = await start(sel, i); await page.keyboard.press(key); await wait(900); eq(await focused(), want || was, what);
  };
  try {
    await visit(s, `/users/${ADMIN}/timeline`);
    await kept('a timeline chip', '.trail-filter .fui-chip', 1); await kept('the same chip again', '.trail-filter .fui-chip', 1);
    await page.keyboard.press('Enter'); await wait(600); // off again, so Show all is there
    const last = await page.$$eval('.trail-filter .fui-chip', (x) => x.at(-1).textContent.trim());
    await kept('Show all, which goes: the last chip', '.trail-filter .fui-button--ghost, .trail-filter button:not(.fui-chip)', 0, 'Enter', ['BUTTON', last]);
    await visit(s, '/people'); await kept("People's kind", '.titles-kinds [role=radio]', 1);
    await visit(s, `/users/${ADMIN}`); await visit(s, '/activity?days=0'); await kept('a header of Activity', '#content thead .fui-data-table__sort', 1);
    await visit(s, '/recap?year=2025'); await kept("the recap's year", '.rc-years [role=radio]', 1);
    eq(s.problems, []);
  } finally { await s.close(); }
});
await journey('welcome: the language chosen last is the one it speaks, although the one before came after it', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800); const { page } = s;
  try {
    await page.setRequestInterception(true); page.on('request', async (r) => { if (r.url().includes('/i18n/de-DE.json')) await wait(900); r.continue(); });
    await visit(s, '/welcome'); await until(() => page.$('#w-language'), 'the languages');
    await page.select('#w-language', 'de-DE'); await wait(100); await page.select('#w-language', 'nb-NO'); await wait(2000);
    const now = () => page.evaluate(() => [document.querySelector('#w-language').value, document.querySelector('.auth-title').textContent, document.documentElement.lang, document.cookie.match(/finstats_lang=([^;]+)/)[1]]);
    eq(await now(), ['nb-NO', 'Velkommen til FinStats', 'nb-NO', 'nb-NO']);
    await page.select('#w-language', 'de-DE'); await until(async () => (await now())[2] === 'de-DE', 'German, chosen last'); eq((await now())[1], 'Willkommen bei FinStats');
  } finally { await s.close(); }
});
await journey('Esc: up from a library after Back, up from everything in it to the library, and back through history where the list is behind', async () => {
  for (const layout of ['finstats', 'simple']) {
    const s = await open(process.env.ADMIN_TOKEN, 1280, 800); const { page } = s;
    if (layout === 'simple') await s.page.evaluateOnNewDocument(() => localStorage.setItem('finstats.layout', 'simple'));
    const lib = '/libraries/' + sql('SELECT id FROM libraries ORDER BY name LIMIT 1'); const other = layout === 'simple' ? '/history' : '/activity';
    const at = (p, what) => until(() => page.evaluate((x) => location.pathname === x, p), `${layout}, ${what}: ${p}, at ${page.url()}`, 4000).then(() => wait(300));
    const go = async (h) => { await page.evaluate((x) => { const a = document.createElement('a'); a.href = x; document.body.append(a); a.click(); a.remove(); }, h); await at(h, 'going'); };
    const esc = async () => { await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('Escape'); };
    const len = () => page.evaluate(() => history.length);
    try {
      await visit(s, other); await go(lib); await go('/libraries'); await page.goBack(); await at(lib, 'Back');
      await esc(); await at('/libraries', 'Esc after Back');
      await go(lib); const before = await len(); await esc(); await at('/libraries', 'Esc from a library opened from the list'); eq(await len(), before, 'it went back, not on');
      await page.goForward(); await at(lib, 'forward'); await page.reload(); await wait(800); await esc(); await at('/libraries', 'Esc after a reload');
      if (layout === 'finstats') { await go(lib); await go(`${lib}/titles`); await esc(); await at(lib, 'Esc from everything in it'); await visit(s, `${lib}/titles`); await esc(); await at(lib, 'Esc from everything in it, opened by itself'); }
      await visit(s, other); const item = '/items/' + sql("SELECT id FROM items WHERE type = 'Movie' LIMIT 1"); await go(item); await esc(); await at(other, 'Esc from a title, back where it was opened');
    } finally { await s.close(); }
  }
});
await journey('import: plays an earlier import gave the wrong person are offered for the trash, once, and go there', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 900); const { page } = s;
  const ids = sql("INSERT INTO playbacks(source, source_id, user_id, user_name, item_id, item_name, item_type, started_at, ended_at, duration_s, play_method) SELECT 'tautulli', 'tautulli:qa-wrong-' || id, user_id, user_name, item_id, item_name, item_type, started_at - 200000, ended_at - 200000, duration_s, play_method FROM playbacks WHERE source = 'jellystat' ORDER BY id LIMIT 2 RETURNING id").split('\n');
  const ask = () => sql(`INSERT OR REPLACE INTO settings(key, value) VALUES ('tautulli_misplaced', '[${ids.join(',')}]')`);
  const offer = () => page.$eval('#import-tautulli .import-misplaced', (e) => e.innerText).catch(() => '');
  const press = (name) => page.evaluate((n) => [...document.querySelectorAll('.import-misplaced button')].find((b) => b.textContent.trim() === n).click(), name);
  const trashed = () => sql(`SELECT COUNT(*) FROM playbacks WHERE id IN (${ids.join(',')}) AND deleted_at IS NOT NULL`);
  try {
    await visit(s, '/settings/import'); eq(await offer(), '', 'nothing to ask about');
    ask(); await visit(s, '/settings/import'); await until(async () => /2 plays/.test(await offer()), 'the offer');
    await press('Keep them'); await until(async () => !(await offer()), 'the offer gone'); eq(trashed(), '0', 'kept');
    ask(); await visit(s, '/settings/import'); await until(offer, 'the offer'); await press('Move to the trash');
    await until(async () => !(await offer()), 'the offer gone'); eq(trashed(), '2', 'in the trash');
    await visit(s, '/settings/audit').catch(() => {}); eq(s.problems, []);
  } finally { sql(`DELETE FROM playbacks WHERE id IN (${ids.join(',')})`); sql("DELETE FROM settings WHERE key = 'tautulli_misplaced'"); await s.close(); }
});
await journey('simple: History keeps its filter, its search and its page in the address, and finds them again by Back', async () => {
  const s = await open(process.env.ADMIN_TOKEN, 1280, 800); const { page } = s;
  await page.evaluateOnNewDocument(() => localStorage.setItem('finstats.layout', 'simple'));
  try {
    const foot = () => page.$eval('.simple-table__count', (e) => e.textContent);
    const chosen = () => page.$$eval('.fui-segmented__option[aria-checked=true]', (x) => x.map((e) => e.textContent));
    const query = () => page.evaluate(() => location.search);
    for (const [route, scope] of [['/history', '#simple-history'], [`/users/${ADMIN}?tab=history`, '#content, .simple-main']]) {
      await visit(s, route); await until(() => page.$('.simple-table tbody tr'), 'the list');
      await page.evaluate(() => [...document.querySelectorAll('.fui-segmented__option')].find((x) => /movie/i.test(x.textContent)).click());
      await until(() => page.evaluate(() => document.querySelector('.simple-table__foot .fui-pagination') && [...document.querySelectorAll('.simple-table .simple-kind')].every((k) => k.dataset.type === 'Movie')), `${route}: only films, and a pager`);
      await page.click('.fui-pagination button[aria-label="Next page"]');
      await until(async () => /26/.test(await foot()), `${route}: page 2`); const was = [await foot(), await chosen()];
      await page.evaluate(() => document.querySelector('.simple-table tbody .simple-table__title a').click()); await until(() => page.evaluate(() => location.pathname.startsWith('/items/')), 'the title'); await wait(400);
      await page.goBack(); await until(() => page.$('.simple-table tbody tr'), 'the list again'); await wait(600);
      eq([await foot(), await chosen()], was, route); assert((await query()).includes('type=Movie') && (await query()).includes('page=2') && (!route.includes('tab') || (await query()).includes('tab=history')), await query());
    }
    await visit(s, '/history'); await page.type('.simple-table__search', 'harbour'); await until(async () => (await query()).includes('q=harbour'), 'the search in the address'); await wait(400); const found = await foot();
    await page.reload({ waitUntil: 'networkidle2' }); await until(() => page.$('.simple-table tbody tr'), 'after a reload'); eq([await foot(), await page.$eval('.simple-table__search', (e) => e.value)], [found, 'harbour']);
    // Typed, and left at once: the next page's address is its own.
    await page.type('.simple-table__search', ' s'); await page.evaluate(() => document.querySelector('a[href="/libraries"]').click()); await wait(700); eq(await page.evaluate(() => location.pathname + location.search), '/libraries');
    await visit(s, '/history?page=9999'); await until(() => page.$('.simple-table tbody tr'), 'the last page instead of one past it', 5000);
    eq(s.problems, []);
  } finally { await s.close(); }
});
}

// What every stage that writes to an instance ends on (lib.mjs), in every part, each of which has a database of its own:
// whatever the journeys planted or made FinStats keep is kept as FinStats keeps an id, and Jellyfin heard only its own.
section('Ids, after everything above');
await check('every id in the database is one FinStats keeps: none without its server, the rows the journeys planted among them', () => everyIdIsKept());
await check('Jellyfin was asked about nobody and nothing by an id with a server in front, in everything this part made FinStats ask', () => jellyfinWasAskedByItsOwnIds(`http://127.0.0.1:${process.env.QA_JF_PORT || 8192}`, 1));

await saveCoverage();
if (GL) await (await GL).close();
await browser.close();
finish();
