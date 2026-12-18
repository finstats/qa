// The HTTP API, from outside: shapes, permissions, hostile input, backups, speed.
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http'; import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { BASE, check, assert, eq, hasKeys, call, ok, scripts, layouts, waitForTask, section, finish, from, mint, bare, kept, bareIds, tellJellyfinItsOwnIds, jellyfinWasAskedByItsOwnIds, everyIdIsKept } from './lib.mjs';
import { run } from '../harness/node.mjs';
import { ROOT, BESIDE } from './root.mjs';

const JF = `http://127.0.0.1:${process.env.QA_JF_PORT || 8192}`;
// The suite's Rust tools (qa/tool), which run.sh builds; `qa-check zip` reads a ZIP through and lists it.
tellJellyfinItsOwnIds(JF);
const TOOLS = process.env.QA_TOOLS || new URL('../tool/target/release', import.meta.url).pathname;
const sql = (q) => execFileSync('sqlite3', ['-readonly', process.env.QA_DB, q], { encoding: 'utf8' }).trim();
const ADMIN = process.env.ADMIN_ID, USER = process.env.USER_ID;
const series = sql("select id from items where type='Series' order by name limit 1");
const movie = sql("select id from items where type='Movie' order by name limit 1");
const library = sql('select id from libraries order by name limit 1');
const person = sql('select person_id from item_people order by person_id limit 1');
const playOfAdmin = sql(`select id from playbacks where user_id='${ADMIN}' order by id desc limit 1`);
const film = sql("select id from items where name='Northern Static' and type='Movie'");   // seeded with a drop-off cliff and rewinds
const subbed = sql("select id from items where name='Paper Moons' and type='Movie'");     // seeded with subtitles switched on
const broken = sql("select id from items where name='Broken Reel' and type='Movie'");     // seeded as a file nobody gets into

// Every GET the UI makes, with the keys the UI reads. `slow`: allowed a larger time budget.
const ENDPOINTS = [
  ['/api/status', ['configured', 'server_name', 'version'], { as: null }],
  ['/api/auth/me', ['user']],
  ['/api/summary', ['active_sessions', 'collector_ok', 'plays_total', 'version']],
  ['/api/now-playing', ['sessions']],
  ['/api/stats/overview?days=30', ['totals', 'previous', 'daily', 'bucket', 'library']],
  ['/api/stats/overview?days=0', ['totals', 'daily']],
  ['/api/stats/top?kind=series&days=0', ['rows']],
  ['/api/stats/top?kind=movies&days=0', ['rows']],
  ['/api/stats/top?kind=users&days=0', ['rows']],
  ['/api/stats/heatmap?days=0', ['plays', 'watch_s']],
  ['/api/stats/playback?days=0', ['methods', 'clients', 'video_codecs', 'resolutions', 'transcode_reasons']],
  ['/api/stats/insights?days=0', ['concurrency', 'network', 'genres', 'client_methods', 'completion'], { slow: true }],
  ['/api/stats/files?days=0', ['broken', 'rewound', 'subtitled']],
  ['/api/keys', ['keys']],
  ['/api/me/watchlist', ['user', 'entries']],
  ['/api/me/appearance', ['finui_preset']],
  ['/api/me/watchlist/keys', ['entries']],
  ['/api/audit', ['total', 'rows', 'kinds']],
  ['/api/stats/groups?days=0', ['totals', 'companions', 'titles', 'recent', 'pairs', 'series', 'people', 'bucket', 'previous']],
  ['/api/library/insights', ['totals', 'resolutions', 'unwatched', 'decades'], { slow: true }],
  [`/api/library/insights?library_id=${library}`, ['totals']],
  ['/api/server', ['info', 'devices', 'plugins', 'scheduled_tasks']],
  ['/api/recap?year=2025', ['totals', 'top_series', 'people', 'days', 'rewatch', 'genres', 'months', 'hours', 'weekdays', 'records', 'years'], { slow: true }],
  ['/api/recap?year=last12', ['totals', 'months'], { slow: true }],
  ['/api/recap', ['year', 'totals'], { slow: true }],
  ['/api/changelog', ['current', 'versions', 'releases']],
  ['/api/licenses', ['version', 'components', 'notices']],
  ['/api/activity?days=0', ['rows', 'total', 'page', 'per_page', 'sources']],
  [`/api/activity/${playOfAdmin}`, []],
  ['/api/users', ['users']],
  [`/api/users/${ADMIN}?days=0`, ['user', 'totals', 'streaks', 'ips', 'devices']],
  [`/api/users/${ADMIN}/shows`, ['shows', 'streaks', 'editable']],
  [`/api/users/${ADMIN}/timeline`, ['user', 'stops', 'next', 'libraries']],
  ['/api/libraries', ['libraries']],
  ['/api/people', ['total', 'page', 'page_size', 'kinds', 'items']],
  ['/api/library/recent', ['items']],
  [`/api/libraries/${library}?days=0`, ['library', 'top', 'recently_added']],
  [`/api/libraries/${library}/titles`, ['total', 'page', 'page_size', 'types', 'items']],
  [`/api/items/${series}?days=0`, ['item', 'totals', 'seasons', 'people', 'watchers']],
  [`/api/items/${movie}?days=0`, ['item', 'totals', 'people', 'insights']],
  [`/api/items/${film}?days=0`, ['item', 'totals', 'people', 'insights']],
  [`/api/people/${person}?days=0`, ['person', 'totals', 'titles', 'watchers']],
  ['/api/search?q=rookery', ['items', 'users', 'people'], { slow: true }],
  ['/api/events', ['rows', 'total']],
  ['/api/settings', ['active_interval_s', 'idle_interval_s', 'backup_every_d', 'known_home_addresses']],
  ['/api/permissions', ['available', 'defaults', 'users']],
  ['/api/tasks', ['tasks', 'collector', 'db']],
  ['/api/backups', ['backups', 'scheduled', 'keep']],
];

section('Every endpoint answers with what the UI reads');
for (const [path, keys, o = {}] of ENDPOINTS) {
  await check(path.replace(/[0-9a-f]{32}/g, ':id'), async () => { const d = await ok(path, { as: 'as' in o ? o.as : 'admin' }); hasKeys(d, keys, path); });
}

section('The numbers agree with each other and with the database');
await check('activity total equals the rows in the database', async () => {
  const d = await ok('/api/activity?days=0&per_page=1');
  eq(d.total, Number(sql('select count(*) from playbacks')));
});
await check('activity says which trackers the history came from, and filters on one', async () => {
  const all = await ok('/api/activity?days=0&per_page=1');
  const held = Array.from(new Set(sql('select distinct source from playbacks').split('\n').filter(Boolean)));
  // Always the same order, so the filter on the page never reshuffles.
  eq(all.sources, ['live', 'jellystat', 'streamystats'].filter((x) => held.includes(x)));
  for (const source of all.sources) {
    const d = await ok(`/api/activity?days=0&per_page=200&source=${source}`);
    eq(d.total, Number(sql(`select count(*) from playbacks where source='${source}'`)), source);
    assert(d.rows.every((r) => r.source === source), `a row from somewhere else came back for ${source}`);
  }
  // The sum of the parts is the whole: no play belongs to no tracker.
  let sum = 0;
  for (const source of all.sources) sum += (await ok(`/api/activity?days=0&per_page=1&source=${source}`)).total;
  eq(sum, all.total);
  // What it is made of does not depend on the view: the same list however the page is filtered.
  for (const q of ['days=7', 'days=0&method=Transcode', 'days=0&type=Movie', 'days=0&q=zzzzzz', 'days=0&source=live'])
    eq((await ok(`/api/activity?${q}&per_page=1`)).sources, all.sources, q);
});
await check('a tracker finstats does not know is all of them, and reaches no SQL', async () => {
  const all = await ok('/api/activity?days=0&per_page=1');
  for (const bad of ['', 'all', 'LIVE', 'nonsense', "' OR 1=1 --", "live' --", '%', '../live']) {
    const d = await ok(`/api/activity?days=0&per_page=1&source=${encodeURIComponent(bad)}`);
    eq(d.total, all.total, `source=${bad}`);
  }
  eq(Number(sql('select count(*) from playbacks')), all.total, 'the table changed');
});
await check('…and a person is told only which trackers their own history came from', async () => {
  const d = await ok('/api/activity?days=0&per_page=1', { as: 'user' });
  const own = sql(`select distinct source from playbacks where user_id='${USER}'`).split('\n').filter(Boolean);
  eq(d.sources, ['live', 'jellystat', 'streamystats'].filter((x) => own.includes(x)));
  // Asking about somebody else does not widen it.
  assert(own.length > 0, 'the person has no history at all, so nothing here is told apart');
  for (const who of [ADMIN, bare(ADMIN)]) {
    const other = await ok(`/api/activity?days=0&per_page=1&user_id=${who}`, { as: 'user' });
    eq([other.sources, other.total], [d.sources, d.total], `asked about ${who}`);
  }
});
await check('a filter can name several values at once', async () => {
  const n = async (q) => (await ok(`/api/activity?days=0&per_page=1&${q}`)).total;
  const [movies, episodes, audio, both] = [await n('type=Movie'), await n('type=Episode'), await n('type=Audio'), await n('type=Movie,Episode')];
  eq(both, movies + episodes, 'films and episodes together');
  assert(both > movies && both > episodes, 'naming two types returned no more than one');
  // …and keeps the rest out: music is not in it.
  eq(await n('type=Movie,Episode,Audio'), movies + episodes + audio);
  // "Other" is everything the three named ones are not, so all four is no filter at all.
  eq(await n('type=Movie,Episode,Audio,Other'), await n(''));
  eq(await n('type=Movie,Other'), movies + (await n('type=Other')));
  // The same for play method and for which tracker recorded it.
  eq(await n('method=DirectPlay,Transcode'), (await n('method=DirectPlay')) + (await n('method=Transcode')));
  const sources = (await ok('/api/activity?days=0&per_page=1')).sources;
  if (sources.length > 1) {
    let sum = 0;
    for (const s of sources) sum += await n(`source=${s}`);
    eq(await n(`source=${sources.join(',')}`), sum);
  }
  // Naming nothing, or repeating, or padding: all the same request.
  for (const q of ['type=', 'type=,,', 'type=Movie,Movie,Movie&method=', `type=${Array(200).fill('Movie').join(',')}`]) {
    const got = await n(q);
    eq(got, q.startsWith('type=Movie') ? movies : await n(''), q.slice(0, 40));
  }
});
await check('several users can be asked for, and only by somebody who may see them', async () => {
  const n = async (q, as = 'admin') => (await ok(`/api/activity?days=0&per_page=1&${q}`, { as })).total;
  const mine = Number(sql(`select count(*) from playbacks where user_id='${USER}'`));
  const theirs = Number(sql(`select count(*) from playbacks where user_id='${ADMIN}'`));
  eq(await n(`user_id=${USER}`), mine);
  eq(await n(`user_id=${USER},${ADMIN}`), mine + theirs, 'two people together');
  // Repeats and unknown ids do not widen it.
  eq(await n(`user_id=${USER},${USER}`), mine);
  eq(await n(`user_id=${USER},ffffffffffffffffffffffffffffffff`), mine);
  assert(mine > 0 && theirs > 0 && mine !== theirs, `${mine} and ${theirs} plays cannot be told apart`);
  // A person is who they are with their server in front of the id and without it (an address from before 2.5.0): the same
  // plays, and named both ways at once still one person.
  eq(await n(`user_id=${bare(USER)}`), mine, 'asked by the id Jellyfin knows them by');
  eq(await n(`user_id=${bare(USER)},${ADMIN}`), mine + theirs, 'one named each way');
  eq(await n(`user_id=${bare(USER)},${USER}`), mine, 'the same person named both ways is not two');
  eq(await n(`user_id=2:${bare(USER)}`), 0, 'the same id on another server is nobody here');
  // Somebody who may only see themselves gets themselves, however many the URL names, and however it names them.
  for (const other of [ADMIN, bare(ADMIN)]) {
    eq(await n(`user_id=${other}`, 'user'), mine, `user_id=${other}`);
    eq(await n(`user_id=${other},${USER}`, 'user'), mine);
    eq(await n(`user_id=${other},${USER},${other}`, 'user'), mine);
    const rows = (await ok(`/api/activity?days=0&per_page=200&user_id=${other},${USER}`, { as: 'user' })).rows;
    assert(rows.length > 0 && rows.every((r) => r.user_id === USER), 'a user filter widened what a plain user sees');
  }
});
await check('overview totals equal the sum over every play', async () => {
  const d = await ok('/api/stats/overview?days=0');
  eq(d.totals.plays, Number(sql('select count(*) from playbacks')), 'plays');
  // Plays in progress keep growing between the two reads.
  const still = Number(sql('select coalesce(sum(duration_s), 0) from playbacks where active = 0')), live = Number(sql('select count(*) from playbacks where active = 1'));
  assert(d.totals.watch_s >= still && d.totals.watch_s <= still + live * 86400, `watch_s ${d.totals.watch_s} vs ${still}`);
});
await check('the daily series adds up to the total', async () => {
  const d = await ok('/api/stats/overview?days=30');
  eq(d.daily.reduce((a, x) => a + x.plays, 0), d.totals.plays);
});
await check('a series page counts its episodes’ plays', async () => {
  const d = await ok(`/api/items/${series}?days=0`);
  eq(d.totals.plays, Number(sql(`select count(*) from playbacks where series_id='${series}'`)));
  eq(d.seasons.flatMap((s) => s.episodes).reduce((a, e) => a + e.plays, 0), d.totals.plays, 'episodes add up');
});
await check('an item says whether it has a picture of its own (an episode page shows its still, else the show’s poster)', async () => {
  for (const type of ['Movie', 'Episode']) {
    const [id, has] = sql(`select id, image_tag is not null from items where type='${type}' order by id limit 1`).split('|');
    const d = await ok(`/api/items/${id}?days=0`);
    eq(d.item.has_image, has === '1', `${type} has_image`);
  }
});
await check('a person’s plays are counted once even with two credits on a title', async () => {
  const d = await ok(`/api/people/${person}?days=0`);
  eq(d.totals.plays, Number(sql(`select count(*) from playbacks p where coalesce(p.series_id, p.item_id) in (select item_id from item_people where person_id='${person}')`)));
});
await check('recap: months add up to the year, every active day is in the calendar', async () => {
  const d = await ok('/api/recap?year=2025');
  eq(d.months.reduce((a, m) => a + m.watch_s, 0), d.totals.watch_s, 'months');
  eq(d.days.length, d.totals.active_days, 'days');
  eq(d.days.reduce((a, x) => a + x.plays, 0), d.totals.plays, 'plays per day');
  assert(d.rewatch.share >= 0 && d.rewatch.share <= 1, 'rewatch share is a fraction');
});
await check('a year with nothing in it is empty, not an error', async () => { const d = await ok('/api/recap?year=1999'); eq(d.empty, true); });
await check('recently added: newest first, at most what was asked for, every episode of a show and day counted once, open to every signed-in user', async () => {
  const d = await ok('/api/library/recent?limit=30'); assert(d.items.length > 0 && d.items.length <= 30, `${d.items.length} items`);
  let last = Infinity; for (const x of d.items) { hasKeys(x, ['kind', 'type', 'id', 'name', 'image_item_id', 'added_at'], 'entry'); assert(x.added_at <= last, 'not newest first'); last = x.added_at; }
  const e = d.items.find((x) => x.kind === 'episodes'); assert(e, 'no episodes in the demo list');
  const day = sql(`select date(${e.added_at}, 'unixepoch', 'localtime')`);
  eq(e.episodes, Number(sql(`select count(*) from items where type='Episode' and removed=0 and series_id='${e.id}' and date(date_created,'unixepoch','localtime')='${day}'`)), 'episodes that day');
  eq((await ok('/api/library/recent?limit=3')).items.length, 3); eq((await ok('/api/library/recent?limit=0')).items.length, 1, 'limit is clamped');
  eq((await ok('/api/library/recent?limit=3', { as: 'user' })).items.length, 3, 'a user without permissions');
  eq((await call('/api/library/recent?limit=abc')).status, 400);
});
await check('the timeline pages join up: no stop twice, none split, every play counted once, newest first', async () => {
  let before = '', plays = 0, last = Infinity, pages = 0; const whole = await ok(`/api/users/${ADMIN}/timeline?limit=60`);
  const firstOfWhole = whole.stops.slice(0, 20).map((x) => `${x.id}|${x.from}|${x.plays}`), small = [];
  do { const d = await ok(`/api/users/${ADMIN}/timeline?limit=7&before=${before}`); assert(d.stops.length <= 7); pages++;
    for (const x of d.stops) { assert(x.from <= last, 'not newest first'); last = x.from; plays += x.plays; if (small.length < 20) small.push(`${x.id}|${x.from}|${x.plays}`); hasKeys(x, ['kind', 'type', 'id', 'name', 'image_item_id', 'from', 'to', 'plays', 'titles', 'watch_s'], 'stop'); }
    before = d.next || ''; } while (before && pages < 400);
  eq(small, firstOfWhole, 'page size changes the stops');
  eq(plays, Number(sql(`select count(*) from playbacks where user_id='${ADMIN}' and duration_s >= coalesce((select json_extract(value,'$.min_play_s') from settings where key='settings'), 0)`)), 'plays on the timeline');
});
await check('the timeline filters by library and refuses nonsense', async () => {
  const d = await ok(`/api/users/${ADMIN}/timeline`); const lib = d.libraries.find((l) => l.collection_type === 'movies'); assert(lib, 'no movie library');
  const only = await ok(`/api/users/${ADMIN}/timeline?libraries=${lib.id}`); assert(only.stops.length && only.stops.every((x) => x.type === 'Movie'), 'other types in a movie library');
  for (const bad of ['libraries=nope', "libraries=' OR 1=1 --", 'before=abc', 'before=1.x']) eq((await call(`/api/users/${ADMIN}/timeline?${bad}`)).status, 400, bad);
  eq((await call(`/api/users/${'0'.repeat(32)}/timeline`)).status, 404, 'unknown user');
});
await check('paging walks the whole list without repeats', async () => {
  const seen = new Set(); let page = 1, total = Infinity;
  while (seen.size < Math.min(total, 450)) { const d = await ok(`/api/activity?days=0&per_page=150&page=${page++}&sort=title&dir=asc`); total = d.total; for (const r of d.rows) { assert(!seen.has(r.id), `play ${r.id} on two pages`); seen.add(r.id); } if (!d.rows.length) break; }
  assert(seen.size >= Math.min(total, 450), `only ${seen.size} of ${total}`);
});

section('Sorting');
const sorted = (arr, dir, cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)) => arr.every((v, i) => i === 0 || (dir === 'asc' ? cmp(arr[i - 1], v) <= 0 : cmp(arr[i - 1], v) >= 0));
for (const [key, field] of [['watched', 'duration_s'], ['progress', 'completion'], ['when', 'ended_at']]) {
  for (const dir of ['asc', 'desc']) await check(`activity by ${key}, ${dir}`, async () => {
    const rows = (await ok(`/api/activity?days=0&per_page=200&sort=${key}&dir=${dir}`)).rows.filter((r) => r[field] != null && !r.active);
    assert(rows.length > 50 && sorted(rows.map((r) => r[field]), dir), `${field} is not in ${dir} order`);
  });
}
await check('activity by title is A–Z then Z–A, ignoring case', async () => {
  const name = (r) => (r.series_name || r.item_name).toLowerCase();
  const a = (await ok('/api/activity?days=0&per_page=200&sort=title&dir=asc')).rows.map(name), z = (await ok('/api/activity?days=0&per_page=200&sort=title&dir=desc')).rows.map(name);
  assert(sorted(a, 'asc') && sorted(z, 'desc') && a[0] <= z[0]);
});
await check('an unknown sort key falls back to newest first instead of reaching SQL', async () => {
  const d = await ok(`/api/activity?days=0&per_page=50&sort=${encodeURIComponent('p.id; DROP TABLE playbacks;--')}&dir=asc`);
  assert(sorted(d.rows.filter((r) => !r.active).map((r) => r.ended_at), 'desc'));
  assert(Number(sql('select count(*) from playbacks')) > 0);
});

section('Search');
await check('finds a title from words in any order', async () => { const d = await ok('/api/search?q=' + encodeURIComponent('rules kitchen')); assert(d.items.some((i) => /Kitchen Rules/.test(i.name)), JSON.stringify(d.items.map((i) => i.name))); });
await check('forgives a typo', async () => { const d = await ok('/api/search?q=rookry'); assert(d.items.some((i) => i.name === 'The Rookery'), JSON.stringify(d.items.map((i) => i.name))); });
await check('finds cast and crew by name, misspelt too, with how many titles they are in; nobody whose titles are all gone', async () => {
  const [pid, name] = sql("select ip.person_id, ip.name from item_people ip join items i on i.id = ip.item_id and i.removed = 0 where length(ip.name) > 9 and ip.name like '% %' group by ip.person_id order by count(distinct ip.item_id) desc, ip.person_id limit 1").split('|');
  const titles = Number(sql(`select count(distinct ip.item_id) from item_people ip join items i on i.id = ip.item_id and i.removed = 0 where ip.person_id='${pid}'`));
  const d = await ok('/api/search?q=' + encodeURIComponent(name)); eq(d.people[0].id, pid, 'first hit'); eq(d.people[0].titles, titles, 'titles'); hasKeys(d.people[0], ['id', 'name', 'has_image', 'is_actor', 'is_director', 'titles'], 'person');
  const [first, last] = [name.split(' ')[0], name.split(' ').slice(-1)[0]]; const typo = last.slice(0, 2) + last[3] + last[2] + last.slice(4);
  assert((await ok('/api/search?q=' + encodeURIComponent(`${typo} ${first}`))).people.some((p) => p.id === pid), `“${typo} ${first}” did not find ${name}`);
  assert((await ok('/api/search?q=' + encodeURIComponent(name), { as: 'user' })).people.some((p) => p.id === pid), 'a user without permissions');
  assert((await ok('/api/search?q=a')).people.length <= 8, 'more than 8 people');
});
await check('nonsense finds nothing', async () => { const d = await ok('/api/search?q=zzzqqqxxy'); eq(d.items.length, 0); });

await check('the licence notice covers every crate and carries the texts themselves', async () => {
  const d = await ok('/api/licenses');
  const crates = d.components.filter((c) => c.kind === 'crate');
  assert(crates.length > 100, `only ${crates.length} crates listed`);
  for (const c of d.components) {
    assert(c.license || c.notices.length, `${c.name} is listed with no licence at all`);
    for (const i of c.notices) assert(d.notices[i] && d.notices[i].text.length > 20, `${c.name} points at licence text ${i}, which is not there`);
  }
  const own = d.components.find((c) => c.kind === 'app');
  assert(own && d.notices[own.notices[0]].text.includes('GNU GENERAL PUBLIC LICENSE'), 'finstats’ own licence text is missing');
  const fonts = d.components.filter((c) => c.kind === 'bundled' && c.license === 'OFL-1.1');
  // Every font the pages may use (its licence sits beside it in web/assets/fonts), and Inter again as TTF for the cards.
  const beside = fs.readdirSync(path.join(ROOT, 'web/assets/fonts')).filter((f) => /^LICENSE-.*\.txt$/.test(f)).length;
  eq(fonts.length, beside + 1, 'the bundled fonts: every one the pages may use, and Inter as TTF for the cards');
  return `${d.components.length} components, ${d.notices.length} texts`;
});

section('Who may see what');
const PROTECTED = ENDPOINTS.map((e) => e[0]).filter((p) => p !== '/api/status');
await check(`without a session every endpoint is 401 (${PROTECTED.length} checked)`, async () => {
  const leaks = []; for (const p of PROTECTED) { const r = await call(p, { as: null }); if (r.status !== 401) leaks.push(`${p} → ${r.status}`); }
  assert(!leaks.length, leaks.join(', '));
});
await check('a made-up session is 401 too', async () => { const r = await call('/api/summary', { as: null, headers: { Cookie: 'finstats_session=' + 'a'.repeat(64) } }); eq(r.status, 401); });
for (const p of ['/api/settings', '/api/permissions', '/api/tasks', '/api/backups', '/api/server', '/api/events'])
  await check(`a user without permissions gets 403 on ${p}`, async () => { const r = await call(p, { as: 'user' }); eq(r.status, 403); });
await check('…the user list holds nobody but themselves', async () => { const d = await ok('/api/users', { as: 'user' }); eq(d.users.map((u) => u.id), [USER]); });
await check('…and sees only their own plays, without addresses or file paths', async () => {
  const d = await ok('/api/activity?days=0&per_page=200', { as: 'user' });
  assert(d.rows.length > 0 && d.rows.every((r) => r.user_id === USER), 'someone else’s play is in the list');
  assert(d.rows.every((r) => r.remote_ip == null && r.device_id == null), 'an address or device id leaked');
  eq(d.total, Number(sql(`select count(*) from playbacks where user_id='${USER}'`)));
});
await check('…and their own page names their devices but gives no device id', async () => {
  // 2.0.2: the devices list on /api/users/:id selected device_id for everyone; it is see_network's, as in every play.
  const d = await ok(`/api/users/${USER}?days=0`, { as: 'user' });
  assert(d.devices.length > 0, 'no devices to look at');
  assert(d.devices.every((x) => x.device_id == null), `a device id leaked: ${JSON.stringify(d.devices[0])}`);
});
await check('…asking for someone else by id changes nothing', async () => {
  const own = Number(sql(`select count(*) from playbacks where user_id='${USER}'`));
  assert(own > 0 && own !== Number(sql(`select count(*) from playbacks where user_id='${ADMIN}'`)), 'their history cannot be told from the other person’s');
  for (const who of [ADMIN, bare(ADMIN)]) {
    const d = await ok(`/api/activity?days=0&user_id=${who}&per_page=50`, { as: 'user' });
    assert(d.rows.length > 0 && d.rows.every((r) => r.user_id === USER), `asked as ${who}`);
    eq(d.total, own, `asked as ${who}`);
    const o = await ok(`/api/stats/overview?days=0&user_id=${who}`, { as: 'user' });
    eq(o.totals.plays, own, `the overview, asked as ${who}`);
  }
});
await check('…cannot open another person’s profile or play', async () => {
  // By the id FinStats keeps and by the one an address from before 2.5.0 holds: the same person, the same refusal. And
  // the administrator opens both, so what is refused is somebody who is there.
  for (const who of [ADMIN, bare(ADMIN)]) {
    const r = await call(`/api/users/${who}?days=0`, { as: 'user' }); assert([403, 404].includes(r.status), `profile of ${who} → ${r.status}`);
    const t = await call(`/api/users/${who}/timeline`, { as: 'user' }); eq(t.status, 403, `timeline of ${who}`);
    eq((await ok(`/api/users/${who}?days=0`)).user.id, ADMIN, `the administrator’s own page, asked as ${who}`);
  }
  for (const who of [USER, bare(USER)]) { await ok(`/api/users/${who}/timeline`, { as: 'user' }); eq((await ok(`/api/users/${who}?days=0`, { as: 'user' })).user.id, USER, `their own page, asked as ${who}`); }
  const p = await call(`/api/activity/${playOfAdmin}`, { as: 'user' }); assert([403, 404].includes(p.status), `play → ${p.status}`);
});
await check('…a title’s and a person’s numbers cover only their own watching', async () => {
  const it = await ok(`/api/items/${series}?days=0`, { as: 'user' }); assert(it.watchers.every((w) => w.user_id === USER)); eq(it.item.path ?? null, null, 'file path');
  const pe = await ok(`/api/people/${person}?days=0`, { as: 'user' }); assert(pe.totals.users <= 1 && pe.watchers.every((w) => w.user_id === USER));
});
await check('…the recap is always their own, whatever user_id says', async () => { for (const who of [ADMIN, bare(ADMIN)]) { const d = await ok(`/api/recap?year=2025&user_id=${who}`, { as: 'user' }); eq(d.scope.user_id, USER, `asked as ${who}`); } });
await check('an administrator can open another person’s recap', async () => { for (const who of [USER, bare(USER)]) { const d = await ok(`/api/recap?year=2025&user_id=${who}`); eq(d.scope.user_id, USER, `asked as ${who}`); } });
await check('a user cannot delete a play, mark someone else’s episodes, or change settings', async () => {
  eq((await call(`/api/activity/${playOfAdmin}`, { as: 'user', method: 'PUT', body: { deleted: true } })).status, 403, 'delete');
  eq((await call('/api/settings', { as: 'user', method: 'PUT', body: { min_play_s: 1 } })).status, 403, 'settings');
  for (const who of [USER, bare(USER)]) eq((await call(`/api/permissions/users/${who}`, { as: 'user', method: 'PUT', body: { permissions: ['manage'] } })).status, 403, `self-promotion, asked as ${who}`);
  eq(sql(`select count(*) from user_permissions where user_id like '%${bare(USER)}' and permissions like '%manage%'`), '0', 'the grant was kept all the same');
});

await check('a manager who may not see everyone cannot put somebody else’s play in the trash, nor learn it exists', async () => {
  // `manage` without `see_everyone` was handed any play by its id: somebody else's viewing vanished from every page.
  const listed = (await ok('/api/permissions')).users.find((u) => u.id === USER);
  assert(listed, 'the person is not in /api/permissions by the id FinStats keeps, so what they held could not be put back');
  const before = listed.permissions || [];
  const set = async (keys) => eq((await call(`/api/permissions/users/${USER}`, { method: 'PUT', body: { permissions: keys } })).status, 200);
  await set(['sign_in', 'manage']);
  try {
    const theirs = sql(`select id from playbacks where user_id = '${ADMIN}' and active = 0 and deleted_at is null order by id desc limit 1`);
    assert(/^\d+$/.test(theirs), 'the other person has no finished play to reach for');
    const r = await call(`/api/activity/${theirs}`, { as: 'user', method: 'PUT', body: { deleted: true } });
    if (r.status === 200) await call(`/api/activity/${theirs}`, { method: 'PUT', body: { deleted: false } });
    eq(r.status, 404, 'somebody else’s finished play');
    eq(sql(`select deleted_at is null from playbacks where id = ${theirs}`), '1', 'it went to the trash all the same');
    const own = sql(`select id from playbacks where user_id = '${USER}' and active = 0 and deleted_at is null order by id desc limit 1`);
    assert(/^\d+$/.test(own), 'they have no finished play of their own');
    eq((await call(`/api/activity/${own}`, { as: 'user', method: 'PUT', body: { deleted: true } })).status, 200, 'their own play');
    eq((await call(`/api/activity/${own}`, { as: 'user', method: 'PUT', body: { deleted: false } })).status, 200, 'and back');
  } finally { await set(before); }
});

section('Writes and hostile input');
await check('a write from another origin is refused', async () => { const r = await call('/api/settings', { method: 'PUT', body: { min_play_s: 5 }, origin: 'https://evil.example' }); eq(r.status, 403); });
await check('a foreign Origin cannot vouch for itself with an X-Forwarded-Host header', async () => {
  // The second lock (`same_origin`) is defence-in-depth behind the SameSite=Lax cookie. It was
  // pickable by one header: `Origin: https://evil` + `X-Forwarded-Host: evil` sailed through, because
  // the check honoured a client-supplied forwarded host. It is trusted only under FINSTATS_TRUST_PROXY
  // now (the QA instance runs without it), the same gate `client_ip` uses.
  const before = (await ok('/api/settings')).min_play_s;
  for (const headers of [
    { Origin: 'https://evil.example', 'X-Forwarded-Host': 'evil.example' },
    { Origin: 'https://evil.example', 'X-Forwarded-Host': `evil.example, ${new URL(BASE).host}` },
    { Origin: 'http://attacker', 'X-Forwarded-Host': 'attacker' },
    { Origin: 'https://evil.example:443', 'X-Forwarded-Host': 'evil.example:443' },
  ]) {
    const r = await call('/api/settings', { method: 'PUT', body: { min_play_s: before + 3 }, origin: false, headers });
    eq(r.status, 403, `X-Forwarded-Host vouched for ${headers.Origin}: ${r.status}`);
  }
  eq((await ok('/api/settings')).min_play_s, before, 'a spoofed forwarded host changed a setting');
});

await check('settings: a valid change is saved, an invalid one is a 400 and changes nothing', async () => {
  const saved = await call('/api/settings', { method: 'PUT', body: { min_play_s: 7 } }); eq(saved.status, 200); eq(saved.json.min_play_s, 7);
  for (const bad of [{ min_play_s: -1 }, { active_interval_s: 0 }, { idle_interval_s: 999 }, { backup_keep: 0 }, { home_addresses: ['not-an-ip'] }, { default_permissions: ['root'] }, { min_play_s: 'lots' }])
    eq((await call('/api/settings', { method: 'PUT', body: bad })).status, 400, JSON.stringify(bad));
  eq((await ok('/api/settings')).min_play_s, 7);
  await call('/api/settings', { method: 'PUT', body: { min_play_s: 0 } });
});
await check('a home address entered by hand re-decides every play from it, and taking it out decides them again', async () => {
  const ip = '198.51.100.90';
  const local = () => sql(`select group_concat(distinct is_local) from playbacks where remote_ip = '${ip}'`);
  const n = Number(sql(`select count(*) from playbacks where remote_ip = '${ip}'`));
  assert(n > 0, `no play from ${ip} to re-decide`);
  eq(local(), '0', 'the plays started out local');
  const remote = Number(sql('select count(*) from playbacks where is_local = 0'));
  try {
    const r = await call('/api/settings', { method: 'PUT', body: { home_addresses: [ip] } });
    eq(r.status, 200, r.text);
    eq(local(), '1', 'plays from a home address still count as remote');
    eq(Number(sql('select count(*) from playbacks where is_local = 0')), remote - n, 'other plays were re-decided too');
    assert((await ok('/api/settings')).known_home_addresses.some((a) => (a.address || a) === ip || JSON.stringify(a).includes(ip)), 'the address is not listed as home');
    // What the pages say follows: a play from it reads as local to somebody who may see addresses.
    const play = sql(`select id from playbacks where remote_ip = '${ip}' limit 1`);
    eq((await ok(`/api/activity/${play}`)).is_local, true, 'the play page still says remote');
    const audit = JSON.parse(sql("select detail from audit where kind = 'setting_changed' order by id desc limit 1"));
    assert(JSON.stringify(audit).includes('home_addresses'), `the change is not audited: ${JSON.stringify(audit)}`);
  } finally {
    eq((await call('/api/settings', { method: 'PUT', body: { home_addresses: [] } })).status, 200);
  }
  eq(local(), '0', 'taking the address out left its plays local');
  eq(Number(sql('select count(*) from playbacks where is_local = 0')), remote, 'the history did not go back to how it was');
});
await check('the address lookup asks once, says nothing about finstats, and makes plays from the answer local', async () => {
  // The one request finstats makes to a stranger by default, so the promise in the README is held here: it says nothing
  // that identifies this install (no version, no id, no key, no cookie, no query), and only when asked.
  const SINK_BASE = process.env.SINK_BASE;
  const ip = '198.51.100.200';
  const local = () => sql(`select group_concat(distinct is_local) from playbacks where remote_ip = '${ip}'`);
  assert(Number(sql(`select count(*) from playbacks where remote_ip = '${ip}'`)) > 0, `no play from ${ip}`);
  eq(local(), '0', 'the plays started out local');
  const asks = async () => (await (await fetch(`${SINK_BASE}/qa/seen`)).json()).seen.filter((m) => m.path === '/ip');
  await fetch(`${SINK_BASE}/qa/seen`, { method: 'DELETE' });
  // Switched off, pressing the button asks nobody.
  const off = await call('/api/settings/public-ip', { method: 'POST' });
  assert(off.status >= 400, `a lookup was made with the lookup switched off: ${off.status}`);
  eq((await asks()).length, 0, 'switched off, it asked anyway');
  try {
    // Switching it on is the owner asking: one question.
    eq((await call('/api/settings', { method: 'PUT', body: { public_ip_lookup: true } })).status, 200);
    const asked = await (async () => { for (let i = 0; i < 40; i++) { const a = await asks(); if (a.length) return a; await new Promise((r) => setTimeout(r, 100)); } return []; })();
    eq(asked.length, 1, 'switching the lookup on did not ask exactly once');
    const [q] = asked;
    eq([q.method, q.target], ['GET', '/ip'], 'the lookup carried a query or another method');
    const headers = Object.fromEntries(q.headers.map(([k, v]) => [k.toLowerCase(), v]));
    eq(headers['user-agent'], 'finstats', 'the user agent says more than "finstats"');
    const allowed = ['host', 'user-agent', 'accept', 'accept-encoding'];
    eq(Object.keys(headers).filter((k) => !allowed.includes(k)), [], `the lookup sent headers it has no need of: ${JSON.stringify(headers)}`);
    // The answer is this network's address: its plays are now local.
    eq(local(), '1', 'plays from the looked-up address still count as remote');
    eq(sql(`select source from home_addresses where ip = '${ip}'`), 'lookup');
    // Pressing the button asks again, once.
    const again = await call('/api/settings/public-ip', { method: 'POST' }); eq(again.status, 200, again.text);
    eq((await asks()).length, 2, 'the button did not ask exactly once more');
  } finally {
    await call('/api/settings', { method: 'PUT', body: { public_ip_lookup: false } });
    execFileSync('sqlite3', [process.env.QA_DB, `DELETE FROM home_addresses WHERE ip = '${ip}'`]);
    await call('/api/settings', { method: 'PUT', body: { home_addresses: ['192.0.2.1'] } });   // any change of the list re-decides the history…
    await call('/api/settings', { method: 'PUT', body: { home_addresses: [] } });             // …and this puts it back
    await fetch(`${SINK_BASE}/qa/seen`, { method: 'DELETE' });   // the notification checks start from a sink nobody has spoken to
  }
  eq(local(), '0', 'the history did not go back to how it was');
});
await check('a settings write cannot smuggle in the Jellyfin key or address', async () => {
  await call('/api/settings', { method: 'PUT', body: { jellyfin_api_key: 'stolen', jellyfin_url: 'http://evil.example' } });
  eq(sql("select value from settings where key='jellyfin_api_key'"), 'qa-secret-api-key');
});
// 'a'.repeat(60000) is the one that was a 500: SQLite refuses a LIKE pattern over 50 000 characters,
// so a long enough ?q= was an error in the log and a 500 on the wire, from anybody who could sign in.
const HOSTILE = ["'; DROP TABLE playbacks;--", '%', '_', '\\', '"', '<script>alert(1)</script>', ' ', '\u{1F600}'.repeat(50), 'a'.repeat(5000), 'a'.repeat(60000),
  '%'.repeat(2000), '\\'.repeat(2000), 'one two three four five six seven eight nine ten', '../../etc/passwd', '%00', '-1', '1e999'];
await check(`odd text in filters never breaks a query (${HOSTILE.length} inputs × 6 places)`, async () => {
  const bad = [];
  for (const v of HOSTILE) for (const p of [`/api/activity?q=${encodeURIComponent(v)}`, `/api/search?q=${encodeURIComponent(v)}`, `/api/events?q=${encodeURIComponent(v)}`, `/api/activity?user_id=${encodeURIComponent(v)}`,
    `/api/stats/overview?library_id=${encodeURIComponent(v)}`, `/api/activity?type=${encodeURIComponent(v)}&method=${encodeURIComponent(v)}`]) {
    const r = await call(p); if (r.status >= 500) bad.push(`${p.slice(0, 60)} → ${r.status}`);
  }
  assert(!bad.length, bad.join('\n'));
  assert(Number(sql('select count(*) from playbacks')) > 3000, 'the plays are still there');
});
await check('odd numbers and ids are a 4xx or an empty answer, never a 500', async () => {
  const bad = [];
  for (const p of ['/api/activity?days=-5', '/api/activity?days=abc', '/api/activity?page=0', '/api/activity?page=999999', '/api/activity?per_page=100000', '/api/recap?year=banana', '/api/recap?year=99999',
    '/api/items/nope', '/api/users/nope', '/api/libraries/nope', '/api/people/nope', '/api/activity/999999999', '/api/activity/abc', `/api/items/${'f'.repeat(4000)}`, '/api/stats/top?kind=nonsense', '/api/nothing-here']) {
    const r = await call(p); if (r.status >= 500) bad.push(`${p.slice(0, 50)} → ${r.status}`);
  }
  assert(!bad.length, bad.join('\n'));
});
await check('a recap year too far ahead is answered as none asked for, never a 500', async () => {
  const normal = await ok('/api/recap');
  for (const year of [9999, 9998]) {
    const r = await call(`/api/recap?year=${year}`);
    assert(r.status < 500, `recap year ${year} → ${r.status}`);
    eq(r.status, 200);
    eq(r.json.year, year === 9999 ? normal.year : 9998, `recap year ${year}`);
  }
  const card = await call('/api/recap/cards/year?year=9999', { raw: true });
  assert(card.status < 500, `year card → ${card.status}`);
  eq(card.status, 200);
  const normalCard = await call('/api/recap/cards/year', { raw: true });
  eq(normalCard.status, 200);
  assert(Buffer.from(await card.res.arrayBuffer()).equals(Buffer.from(await normalCard.res.arrayBuffer())), 'year 9999 draws the default year card');
  const zip = await call('/api/recap/cards.zip?year=9999', { raw: true });
  assert(zip.status < 500, `cards ZIP → ${zip.status}`);
  eq(zip.status, 200);
  eq(zip.headers.get('content-disposition'), `attachment; filename="finstats-${normal.year}.zip"`, 'the ZIP names the default year');
  await zip.res.arrayBuffer();
});
await check('every endpoint, with every filter it has set to nonsense at once', async () => {
  // The check above is thorough about six places; this one is thorough about the endpoints. Each is
  // asked for with the whole common vocabulary of filters set to the same hostile value, so a new
  // endpoint that forwards a parameter into SQL without meaning to is found by the suite, not later.
  const PARAMS = ['days', 'page', 'per_page', 'sort', 'dir', 'q', 'user_id', 'library_id', 'item_id', 'series_id',
    'kind', 'type', 'method', 'year', 'limit', 'status', 'min_play_s', 'from', 'to'];
  const bad = [];
  for (const v of ["'; DROP TABLE playbacks;--", 'a'.repeat(60000), '-1', '9e99', '%', '\u0000', '../..', '😀']) {
    const qs = PARAMS.map((k) => `${k}=${encodeURIComponent(v)}`).join('&');
    for (const [path] of ENDPOINTS) {
      // 60,000 characters in each of 19 filters is a 1.1 MB request line: refused with 431, and the server may hang up
      // before the client has finished sending it (EPIPE under load in a full run). Both are refusals; only a 5xx is not.
      const r = await call(path + (path.includes('?') ? '&' : '?') + qs).catch((e) => {
        if (v.length > 10000 && /\((EPIPE|ECONNRESET) /.test(e.message)) return { status: 431 };
        throw e;
      });
      if (r.status >= 500) bad.push(`${path.replace(/[0-9a-f]{32}/g, ':id')} with ${v.slice(0, 12)} → ${r.status}`);
    }
  }
  assert(!bad.length, [...new Set(bad)].join('\n'));
  // A path that is mostly rubbish, and a cookie nobody could have been given, are refusals too.
  for (const p of [`/api/items/${'a'.repeat(60000)}`, `/api/users/${'%2e'.repeat(2000)}`, '/api/' + 'x/'.repeat(500)])
    assert((await call(p)).status < 500, `${p.slice(0, 30)}… → 500`);
  assert((await call('/api/summary', { as: null, headers: { Cookie: `finstats_session=${'a'.repeat(30000)}` } })).status === 401);
  return `${ENDPOINTS.length} endpoints × 8 values`;
});

await check('every documented kind of top list answers, ranked and limited, and a person sees only their own plays in it', async () => {
  // clients, devices and libraries are in the contract (the HTTP API page in the docs repository) and no page or check had ever asked for them.
  const kinds = { movies: 'Movie', series: null, music: 'Audio', users: null, clients: 'client', devices: 'device_name', libraries: 'library_id' };
  for (const kind of Object.keys(kinds)) {
    const r = await call(`/api/stats/top?kind=${kind}&days=0&limit=3`);
    eq(r.status, 200, `${kind}: ${r.text.slice(0, 120)}`);
    assert(r.json.rows.length <= 3, `${kind}: the limit of 3 gave ${r.json.rows.length}`);
    for (const row of r.json.rows) hasKeys(row, ['name', 'plays', 'watch_s', 'last_played'], `${kind} row`);
    const w = r.json.rows.map((x) => x.watch_s);
    eq(w, [...w].sort((a, b) => b - a), `${kind} is not by watch time`);
    const p = (await ok(`/api/stats/top?kind=${kind}&days=0&limit=3&sort=plays`)).rows.map((x) => x.plays);
    eq(p, [...p].sort((a, b) => b - a), `${kind} with sort=plays is not by plays`);
  }
  // The counts are the history's: every play with a client is counted under its client, once.
  const everyone = (await ok('/api/stats/top?kind=clients&days=0&limit=100')).rows.reduce((n, x) => n + x.plays, 0);
  eq(everyone, Number(sql('select count(*) from playbacks where client is not null')), 'the clients do not add up to the plays that have one');
  // Somebody who may not see everyone sees their own plays only, whichever list it is.
  const mine = (kind) => call(`/api/stats/top?kind=${kind}&days=0&limit=100`, { as: 'user' });
  const theirs = Number(sql(`select count(*) from playbacks where user_id = '${USER}' and client is not null`));
  const c = await mine('clients'); eq(c.status, 200);
  assert(c.json.rows.reduce((n, x) => n + x.plays, 0) <= theirs, `the user's clients count more plays (${c.json.rows.reduce((n, x) => n + x.plays, 0)}) than the user has (${theirs})`);
  const d = await mine('devices'); eq(d.status, 200);
  const devicesOfUser = sql(`select group_concat(distinct device_name) from playbacks where user_id = '${USER}'`).split(',');
  assert(d.json.rows.every((x) => devicesOfUser.includes(x.name)), `somebody else's device in the user's list: ${d.json.rows.map((x) => x.name)}`);
  const l = await mine('libraries'); eq(l.status, 200);
  const u = await mine('users'); eq(u.status, 200);
  assert(u.json.rows.every((x) => x.id === USER), `another person in the user's list of people: ${u.json.rows.map((x) => x.name)}`);
  eq((await call('/api/stats/top?kind=nonsense&days=0')).status, 400, 'an unknown kind is not refused');
});
await check('unknown things are 404 with a message', async () => { for (const p of ['/api/items/nope', '/api/people/nope', '/api/activity/999999999']) { const r = await call(p); eq(r.status, 404, p); assert(r.json && r.json.error, 'no error text'); } });
await check('nothing outside web/ can be fetched through the static handler', async () => {
  for (const p of ['/assets/../../Cargo.toml', '/assets/%2e%2e/%2e%2e/Cargo.toml', '/assets/..%2f..%2fsrc/main.rs', '/../data/finstats.db', '/assets/js/../../../data/finstats.db']) {
    const r = await call(p, { as: null }); assert(!/\[package\]|fn main|SQLite format/.test(r.text), `${p} served a file`);
  }
});
await check('security headers on pages and on API answers', async () => {
  for (const p of ['/', '/api/status']) { const r = await call(p, { as: null });
    const csp = r.headers.get('content-security-policy') || ''; assert(/default-src 'self'/.test(csp) && /style-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp), `${p}: CSP is ${csp}`);
    eq(r.headers.get('x-content-type-options'), 'nosniff', p); }
});
await check('any client-side route serves the app, unknown assets are 404', async () => {
  for (const p of ['/recap', '/users/abc', '/people/xyz', '/settings']) { const r = await call(p, { as: null }); eq(r.status, 200, p); assert(/<div id="app"|<main|script type="module"/.test(r.text), p); }
  eq((await call('/assets/js/does-not-exist.js', { as: null })).status, 404);
});

// A consolidated adversarial pass, each check asserting the negative. These come from actually
// attacking the running instance; a fix that regressed would flip one of them from a pass to a leak.
section('Hardening: the negatives, asserted');

await check('no auth-required endpoint answers without a session, however the path is dressed up', async () => {
  // Routing tricks that might slip a path past the /api auth nest. A trick that lands on the SPA is
  // fine (the HTML shell carries no data); a trick that returns API JSON without a session is not.
  const tricks = ['/api/./summary', '/api/../api/summary', '/api/%2e/summary', '/api/./users', '/API/summary', '//api/summary',
    '/api/summary?', '/api/users/../settings', '/./api/settings', '/api/%2e/settings'];
  const leaks = [];
  for (const p of tricks) {
    const r = await call(p, { as: null });
    // Data would be a JSON object with one of these telltale keys; the SPA is HTML.
    if (r.json && /plays_total|active_interval_s|"users"|"backups"|server_version/.test(r.text)) leaks.push(`${p} → ${r.status} with data`);
  }
  assert(!leaks.length, leaks.join('\n'));
});

await check('a cookie with no valid token is refused, and quoting or re-casing the token does not slip through', async () => {
  const A = process.env.ADMIN_TOKEN;
  // Every one of these lacks a genuine token: blank, absent, wrong, quoted (quotes are part of the
  // value, so the hash misses), the key re-cased, the token truncated or with trailing junk, and two
  // wrong tokens. All must be 401; none is the exact token finstats minted.
  const bad = [
    'finstats_session=', 'finstats_session', `finstats_session=${'a'.repeat(64)}`, `finstats_session="${A}"`,
    `finstats_session=deadbeef;finstats_session=${'z'.repeat(64)}`, `FINSTATS_SESSION=${A}`,
    `finstats_session=${A.toUpperCase()}`, `finstats_session=${A.slice(0, -1)}`, `finstats_session=${A} x`, `finstats_session=${A}extra`,
  ];
  const through = [];
  for (const c of bad) { const r = await call('/api/auth/me', { as: null, headers: { Cookie: c } }); if (r.status === 200) through.push(c.slice(0, 40)); }
  assert(!through.length, `these opened a session: ${through.join(' | ')}`);
  // The genuine article works, so this tests the lock and not a broken door. Two cookies of the plain name are one too many
  // (2.3.1): which comes first is the browser's to decide, and a sibling host's cookie for the whole domain could be that
  // one. The `__Host-` cookie, which only this host can set, wins over any of them.
  eq((await call('/api/auth/me', { as: null, headers: { Cookie: `finstats_session=${A}` } })).status, 200);
  eq((await call('/api/auth/me', { as: null, headers: { Cookie: `finstats_session=${A};finstats_session=deadbeef` } })).status, 401, 'two plain session cookies chose one');
  eq((await call('/api/auth/me', { as: null, headers: { Cookie: `finstats_session=deadbeef; __Host-finstats_session=${A}` } })).status, 200, 'the __Host- cookie did not win');
});

await check('an injected filter never widens the result set (proof there is no interpolation, not just no 500)', async () => {
  // A classic boolean-injection: if `user_id` were concatenated into SQL, `' OR '1'='1` would return
  // everyone. It is bound and force-scoped, so it names a user that does not exist → nothing.
  const all = (await ok('/api/activity?days=0&per_page=1')).total;
  assert(all > 100, 'the baseline is too small to tell an injection from the truth');
  for (const inj of ["' OR '1'='1", "1' OR '1'='1", "') OR ('1'='1", "%' --", "1 OR 1=1", "'||''"]) {
    const t = (await ok(`/api/activity?days=0&per_page=1&user_id=${encodeURIComponent(inj)}`)).total;
    eq(t, 0, `user_id=${inj} returned ${t} rows, not the empty set an unknown id gives`);
  }
  // The same for the library filter, on a heavy read.
  for (const inj of ["' OR '1'='1", "1) OR (1=1"]) {
    const d = await ok(`/api/stats/overview?days=0&library_id=${encodeURIComponent(inj)}`);
    eq(d.totals.plays, 0, `library_id=${inj} matched ${d.totals.plays} plays`);
  }
});

await check('SQL-shaped input in every filter of every endpoint stays a 4xx or an empty answer, never a 500', async () => {
  const SQLI = ["1' OR '1'='1", "'; DROP TABLE playbacks;--", "' UNION SELECT token_hash FROM sessions--", "1) OR (1=1", "' AND SLEEP(3)--", "1' ORDER BY 99--", "0x27", "') OR sqlite_version()>'0"];
  const spots = [
    ['/api/activity', ['sort', 'dir', 'q', 'user_id', 'library_id', 'item_id', 'series_id', 'type', 'method']],
    ['/api/stats/overview', ['user_id', 'library_id']], ['/api/stats/top', ['kind', 'user_id', 'library_id']],
    ['/api/search', ['q']], ['/api/events', ['q', 'kind']], ['/api/recap', ['year', 'user_id']],
    [`/api/users/${ADMIN}/timeline`, ['cursor', 'library']], ['/api/security/alerts', ['status']],
  ];
  const bad = [];
  for (const [base, params] of spots) for (const p of params) for (const v of SQLI) {
    const r = await call(`${base}${base.includes('?') ? '&' : '?'}${p}=${encodeURIComponent(v)}`);
    if (r.status >= 500) bad.push(`${base} ${p}=${v.slice(0, 16)} → ${r.status}`);
  }
  assert(!bad.length, bad.join('\n'));
  assert(Number(sql('select count(*) from playbacks')) > 3000 && Number(sql('select count(*) from sessions')) >= 1, 'a table is missing after the sweep');
  return `${spots.reduce((n, [, ps]) => n + ps.length, 0)} filters × ${SQLI.length} payloads`;
});

await check('prototype-pollution keys in a JSON body change nothing and never crash', async () => {
  const before = (await ok('/api/settings')).min_play_s;
  for (const raw of ['{"__proto__":{"is_admin":true,"min_play_s":123}}', '{"constructor":{"prototype":{"min_play_s":123}}}', '{"__proto__":{"manage":true}}'])
    assert((await call('/api/settings', { method: 'PUT', body: new TextEncoder().encode(raw), headers: { 'Content-Type': 'application/json' } })).status < 500, raw);
  eq((await ok('/api/settings')).min_play_s, before, 'a __proto__ key reached a real field');
  // And an ordinary object is still unpolluted afterwards (the process did not get a poisoned prototype).
  eq((await call('/api/settings', { method: 'PUT', body: { min_play_s: before } })).status, 200);
});

section('Backups');
let backupName = null;
await check('“Back up now” writes a file', async () => {
  eq((await call('/api/backups', { method: 'POST' })).status, 202);
  const t = await waitForTask('backup'); eq(t.state, 'ok', t.error);
  const list = (await ok('/api/backups')).backups; eq(list.length, 1); backupName = list[0].name; assert(list[0].size_bytes > 10000);
});
await check('it downloads whole when the client asks for compression, as browsers do', async () => {
  const r = await call(`/api/backups/${backupName}`, { raw: true, headers: { 'Accept-Encoding': 'gzip, deflate, br' } });
  eq(r.status, 200); eq(r.headers.get('content-encoding'), null, 'must not be compressed a second time');
  const size = (await ok('/api/backups')).backups[0].size_bytes;
  eq(Number(r.headers.get('content-length')), size, 'content-length');
  assert(/attachment; filename="finstats-backup-/.test(r.headers.get('content-disposition')), 'content-disposition');
  const bytes = Buffer.from(await r.res.arrayBuffer()); eq(bytes.length, size, 'bytes received');
  const lines = zlib.gunzipSync(bytes).toString('utf8').trim().split('\n');
  const head = JSON.parse(lines[0]); eq(head.finstats_backup, 2, 'since 2.5.0 a backup says its ids carry their server'); eq(head.servers.map((s) => s.id), [1]); eq(head.counts.playbacks, lines.filter((l) => l.startsWith('{"r":') || l.includes('"t":"playbacks"')).filter((l) => JSON.parse(l).t === 'playbacks').length, 'play lines');
  for (const secret of ['qa-secret-api-key', process.env.ADMIN_TOKEN, process.env.USER_TOKEN, '127.0.0.1:' + new URL(BASE).port, 'qa-sonarr-key', 'qa-seerr-key', 'qa-qbit-pass', 'qa-tr-pass', 'qa-deluge-pass', new URL(process.env.ARR_BASE).host]) assert(!lines.some((l) => l.includes(secret)), `the backup contains ${secret.slice(0, 6)}…`);
});
await check('restoring it into the same instance adds nothing', async () => {
  const before = sql('select count(*) from playbacks');
  eq((await call(`/api/backups/${backupName}/restore?settings=false`, { method: 'POST' })).status, 202);
  const t = await waitForTask('restore'); eq(t.state, 'ok', t.error); eq(t.result.plays_imported, 0);
  eq(sql('select count(*) from playbacks'), before);
});
await check('a file that is not a backup is refused and changes nothing', async () => {
  eq((await call('/api/backups/restore', { method: 'POST', body: new TextEncoder().encode('{"hello": "world"}\n') })).status, 202);
  const t = await waitForTask('restore'); eq(t.state, 'error'); assert(/not a FinStats backup/i.test(t.error), t.error);
});
await check('only names finstats gives a backup are accepted', async () => {
  for (const n of ['..%2Ffinstats.db', 'finstats.db', '..%2F..%2Fetc%2Fpasswd', 'finstats-backup-20260920-010203.jsonl.gz%2F..%2F..%2Ffinstats.db', 'finstats-backup-20990101-000000.jsonl.gz'])
    for (const [m, body] of [['GET'], ['PUT', { deleted: true }], ['PUT', { deleted: false }]]) eq((await call(`/api/backups/${n}`, { method: m, body })).status, 404, `${m} ${n}`);
  assert(Number(sql('select count(*) from playbacks')) > 0);
});
await check('a backup moved to the trash cannot be used, does not count, comes back, and is refused a name already taken', async () => {
  const at = (name) => call(`/api/backups/${name}`, { method: 'PUT', body: { deleted: true } });
  eq((await call(`/api/backups/${backupName}`, { method: 'DELETE' })).status, 405, 'DELETE still answers');
  eq((await call(`/api/backups/${backupName}`, { as: 'user', method: 'PUT', body: { deleted: true } })).status, 403, 'somebody who is not an administrator moved a backup');
  const before = Math.floor(Date.now() / 1000);
  const r = await at(backupName);
  eq(r.status, 200, r.text);
  hasKeys(r.json, ['ok', 'name', 'deleted', 'deleted_at', 'purge_at']);
  assert(r.json.deleted && r.json.deleted_at >= before && r.json.purge_at === r.json.deleted_at + 30 * 86400, JSON.stringify(r.json));
  // Out of the backups, into the trash, with its own time kept.
  const listed = await ok('/api/backups');
  eq(listed.backups.length, 0, 'a backup in the trash is still listed as a backup');
  const trashed = listed.deleted.find((b) => b.name === backupName);
  assert(trashed && trashed.purge_at === r.json.purge_at && trashed.created_at <= trashed.deleted_at, `the trash: ${JSON.stringify(listed.deleted)}`);
  assert(fs.existsSync(path.join(process.env.QA_DATA, 'backups', 'deleted', `${backupName}.${r.json.deleted_at}`)), 'not where the trash keeps it');
  // Neither downloaded nor restored from while it is there.
  eq((await call(`/api/backups/${backupName}`, { raw: true })).status, 404, 'a backup in the trash was downloaded');
  eq((await call(`/api/backups/${backupName}/restore`, { method: 'POST' })).status, 404, 'a backup in the trash was restored from');
  eq((await call(`/api/backups/${backupName}.${r.json.deleted_at}`, { raw: true })).status, 404, 'its name in the trash was taken for a backup');
  eq(Number(sql("select count(*) from audit where kind = 'backup_deleted' and target = '" + backupName + "'")), 1, 'not audited');
  // Back, and listed again.
  eq((await call(`/api/backups/${backupName}`, { as: 'user', method: 'PUT', body: { deleted: false } })).status, 403);
  const back = await call(`/api/backups/${backupName}`, { method: 'PUT', body: { deleted: false } });
  eq(back.status, 200, back.text);
  eq([back.json.deleted, back.json.deleted_at, back.json.purge_at], [false, null, null]);
  eq((await ok('/api/backups')).backups.map((b) => b.name), [backupName]);
  eq((await call(`/api/backups/${backupName}`, { raw: true })).status, 200, 'the restored backup does not download');
  eq(Number(sql("select count(*) from audit where kind = 'backup_undeleted' and target = '" + backupName + "'")), 1, 'the undo is not audited as its own kind');
  eq((await call(`/api/backups/${backupName}`, { method: 'PUT', body: { deleted: false } })).status, 404, 'a backup not in the trash was restored');
  // A file that has taken the name meanwhile is not overwritten: 409.
  const d = await at(backupName);
  const file = path.join(process.env.QA_DATA, 'backups', backupName);
  fs.writeFileSync(file, 'a newer file of that name');
  try {
    eq((await call(`/api/backups/${backupName}`, { method: 'PUT', body: { deleted: false } })).status, 409, 'a backup came back over a file that took its name');
    eq(fs.readFileSync(file, 'utf8'), 'a newer file of that name');
  } finally { fs.rmSync(file, { force: true }); }
  eq((await call(`/api/backups/${backupName}`, { method: 'PUT', body: { deleted: false } })).status, 200);
  await at(backupName);
  eq((await ok('/api/backups')).backups.length, 0);
  assert(d.status === 200);
});

// ---------------------------------------------------------------- rows that say less than usual
section('A play that says less than the rest');
await check('a play with nothing recorded about how it was played breaks no page', async () => {
  // How a row like this turns up in a real database: a backup written before `play_method` existed,
  // restored into a new one: the restore writes the columns the file has and leaves the rest NULL.
  // `NULL = 'Transcode'` is NULL, not false, and reading that as a boolean made /api/stats/insights
  // a 500 for everyone until the one row was found. Every page that counts plays is asked here.
  execFileSync('sqlite3', [process.env.QA_DB,
    `INSERT INTO playbacks(source, source_id, active, user_id, user_name, item_id, item_name, item_type, started_at, ended_at, duration_s, paused_s, pause_count, seek_count)
     VALUES ('jellystat', 'qa-bare-play', 0, '${USER}', 'sam', '${movie}', 'A film', 'Movie', strftime('%s','now') - 7200, strftime('%s','now') - 3600, 3600, 0, 0, 0)`]);
  try {
    const bad = [];
    for (const path of ENDPOINTS.map((e) => e[0])) {
      const r = await call(path, { as: 'admin' });
      if (r.status !== 200) bad.push(`${path.replace(/[0-9a-f]{32}/g, ':id')} → ${r.status}`);
    }
    assert(!bad.length, bad.join('\n'));
    // …and the counts it belongs to are numbers, not nulls, so nothing prints "null" on screen.
    for (const row of (await ok('/api/stats/insights?days=0')).client_methods || [])
      for (const k of ['direct_play', 'direct_stream', 'transcode'])
        assert(typeof row[k] === 'number', `${row.client}: ${k} is ${JSON.stringify(row[k])}`);
  } finally {
    execFileSync('sqlite3', [process.env.QA_DB, "DELETE FROM playbacks WHERE source_id = 'qa-bare-play'"]);
  }
});

// ---------------------------------------------------------------- importing somebody else's file
section('Importing a Jellystat backup');
// A tracker's file names people and titles as Jellyfin does: the checks take their ids from finstats' database, where each
// has its server in front (2.5.0), so the server is taken off on the way into the file. A file written with `1:` ids is one
// no tracker ever made, and importing it proves nothing about the importer giving an id its server.
const jellystat = (rows) => new TextEncoder().encode(bareIds(
  [JSON.stringify({ type: 'table', table: 'jf_playback_activity' }), ...rows.map((r) => JSON.stringify({ type: 'row', data: r }))].join('\n') + '\n'));
const importFile = async (body, opts = {}) => {
  const r = await call('/api/import/jellystat', { method: 'POST', body, ...opts });
  if (r.status !== 202) return { posted: r, task: null };
  return { posted: r, task: await waitForTask('import') };
};

await check('an import is for managers, and an empty upload is refused at once', async () => {
  eq((await call('/api/import/jellystat', { as: 'user', method: 'POST', body: jellystat([]) })).status, 403);
  eq((await call('/api/import/jellystat', { as: null, method: 'POST', body: jellystat([]) })).status, 401);
  const empty = await call('/api/import/jellystat', { method: 'POST', body: new Uint8Array(0) });
  eq(empty.status, 400, empty.text);
  assert(/empty/i.test(empty.json.error), empty.json.error);
});

await check('a file that is not a Jellystat backup is explained and changes nothing', async () => {
  const before = sql('select count(*) from playbacks');
  for (const [body, why] of [
    [new TextEncoder().encode('hello, this is not a backup\n'), 'plain text'],
    [new TextEncoder().encode('{"type":"row","data":{}}\n'.repeat(60).replace(/"type":"row"/g, '"type":"neither"')), 'lines it does not know'],
    [new TextEncoder().encode('\u0000\u0001\u0002binary rubbish'), 'binary'],
    [new TextEncoder().encode('{"type":"table","table":"jf_playback_activity"}\n{ this line is broken\n'), 'a damaged line'],
  ]) {
    const { posted, task } = await importFile(body);
    eq(posted.status, 202, `${why}: ${posted.text.slice(0, 80)}`);
    eq(task.state, 'error', `${why} was accepted`);
    assert(task.error && task.error.length < 300 && !/panicked|src\/[a-z_]+\.rs/.test(task.error), `${why}: ${task.error}`);
  }
  eq(sql('select count(*) from playbacks'), before, 'a refused file still wrote something');
});

await check('a transcode in an import file keeps only short values, and a page of plays never reads it', async () => {
  // A transcode is stored with each play and read by every page about plays; an import file once planted values big
  // enough that one page of History took gigabytes. What is kept is bounded, and a list leaves it out.
  const at = new Date(Date.UTC(2025, 6, 1, 20, 30, 0)).toISOString();
  const reasons = Array.from({ length: 100000 }, (_, i) => `Reason${i}`).join(',');
  const row = { Id: 'qa-import-fat-transcode', UserId: USER, UserName: 'sam', NowPlayingItemId: movie, NowPlayingItemName: 'Imported film',
    ActivityDateInserted: at, PlaybackDuration: '900', PlayMethod: 'Transcode',
    TranscodingInfo: { VideoCodec: Array(1000).fill(0), AudioCodec: 'aac', HardwareAccelerationType: 'v'.repeat(1000), TranscodeReasons: reasons, Width: 1920 } };
  const { posted, task } = await importFile(jellystat([row]));
  eq(posted.status, 202, posted.text);
  eq(task.state, 'ok', task.error);
  try {
    const stored = sql("select length(transcode) from playbacks where source_id = 'jellystat:qa-import-fat-transcode'");
    assert(Number(stored) > 0 && Number(stored) < 2048, `the stored transcode is ${stored} bytes`);
    const id = sql("select id from playbacks where source_id = 'jellystat:qa-import-fat-transcode'");
    const one = await ok(`/api/activity/${id}`);
    const t = one.transcode || (one.play && one.play.transcode);
    assert(t, `the play's detail lost its transcode: ${JSON.stringify(one).slice(0, 200)}`);
    eq([t.video_codec, t.audio_codec, t.hw_accel, t.width], [null, 'aac', null, 1920], 'what a transcode keeps');
    assert(t.reasons.length <= 32, `${t.reasons.length} reasons kept`);
    const page = await ok('/api/activity?days=0&per_page=200');
    const rows = page.rows || page.items || page.plays || [];
    assert(rows.length, 'the page of plays is empty');
    assert(rows.every((r) => !('transcode' in r)), 'a page of plays carries the transcode');
  } finally {
    execFileSync('sqlite3', [process.env.QA_DB, "DELETE FROM playbacks WHERE source_id = 'jellystat:qa-import-fat-transcode'"]);
  }
});

await check('a real one imports, counts itself, and the same file twice adds nothing', async () => {
  const at = new Date(Date.UTC(2025, 5, 1, 20, 30, 0)).toISOString();
  const rows = [
    { Id: 'qa-import-1', UserId: USER, UserName: 'sam', NowPlayingItemId: movie, NowPlayingItemName: 'Imported film',
      ActivityDateInserted: at, PlaybackDuration: '900', PlayMethod: 'DirectPlay', OriginalContainer: 'mkv' },
    // Half a row: no date. It is skipped rather than being written with a date of its own invention.
    { Id: 'qa-import-2', UserId: USER, NowPlayingItemId: movie },
  ];
  const before = Number(sql('select count(*) from playbacks'));
  const { task } = await importFile(jellystat(rows));
  eq(task.state, 'ok', task.error);
  eq(task.result.plays_imported, 1, 'the half row was imported too');
  eq(Number(sql('select count(*) from playbacks')), before + 1);
  eq(sql("select user_id || ' ' || item_id from playbacks where source_id = 'jellystat:qa-import-1'"), `${USER} ${movie}`, 'the file named them as Jellyfin does; they are kept as finstats keeps them');
  eq(sql("select source from playbacks where source_id = 'jellystat:qa-import-1'"), 'jellystat');
  // Again: the same file is recognised as already here, by source_id.
  const twice = await importFile(jellystat(rows));
  eq(twice.task.state, 'ok', twice.task.error);
  eq(twice.task.result.plays_imported, 0, 'the same file imported twice');
  eq(Number(sql('select count(*) from playbacks')), before + 1);
  execFileSync('sqlite3', [process.env.QA_DB, "DELETE FROM playbacks WHERE source_id = 'jellystat:qa-import-1'"]);
});

await check('a file that writes a server’s number in front of an id does not choose the server: what arrives is the first server’s, whatever it says', async () => {
  // Which server an id belongs to is finstats' to say, never the sender's. A tracker's file naming sam as `2:<sam>` used to
  // be believed: his play was kept under a server finstats does not follow, nobody's history, waiting for whichever server
  // is one day given that number. It is the first server's own odd text now (`1:2:<sam>`), as any other odd id would be.
  const at = (day) => new Date(Date.UTC(2025, 4, day, 20, 30, 0)).toISOString();
  const row = (id, user, item, day) => ({ Id: id, UserId: user, UserName: 'sam', NowPlayingItemId: item, NowPlayingItemName: 'Named with a server', ActivityDateInserted: at(day), PlaybackDuration: '900', PlayMethod: 'DirectPlay' });
  // Written as they are, with nothing taken off (`jellystat` would take the number off, as for a tracker's own file).
  const js = new TextEncoder().encode([{ type: 'table', table: 'jf_playback_activity' },
    { type: 'row', data: row('qa-server-2', `2:${bare(USER)}`, `2:${bare(movie)}`, 2) }, { type: 'row', data: row('qa-server-3', `3:${bare(USER)}`, bare(movie), 3) },
    { type: 'row', data: row('qa-server-1', USER, movie, 4) }, { type: 'row', data: row('qa-server-0', `0:${bare(USER)}`, `99999999999999999999:${bare(movie)}`, 5) }].map((l) => JSON.stringify(l)).join('\n') + '\n');
  const ss = new TextEncoder().encode(JSON.stringify({ exportInfo: { timestamp: '2025-06-05T00:00:00.000Z', serverName: 'QA', version: 'streamystats', exportType: 'backup' }, counts: { sessions: 1 }, server: { id: 2, name: 'QA' },
    sessions: [{ ...ssWatchedByServer2(), userId: `2:${bare(USER)}`, itemId: `2:${bare(movie)}`, mediaSourceId: `2:${bare(movie)}` }], hiddenRecommendations: [] }));
  const samsPlays = () => Number(sql(`select count(*) from playbacks where user_id = '${USER}'`));
  const people = () => sql('select group_concat(id, \' \') from (select id from users order by id)');
  const before = { plays: samsPlays(), people: people(), listed: (await ok('/api/users')).users.map((u) => u.name).sort() };
  try {
    const a = await importFile(js); eq([a.task && a.task.state, a.task && a.task.result.plays_imported], ['ok', 4], a.task ? a.task.error : a.posted.text);
    eq(people(), before.people, 'a file of plays made somebody');
    eq((await ok('/api/users')).users.map((u) => u.name).sort(), before.listed, 'a second sam is listed');
    const b = await call('/api/import/streamystats', { method: 'POST', body: ss }); eq(b.status, 202, b.text);
    const t = await waitForTask('import_streamystats'); eq([t.state, t.result.plays_imported], ['ok', 1], t.error);
    const landed = sql("select group_concat(source_id || ' ' || user_id || ' ' || item_id || ' ' || server_id, ' | ') from (select * from playbacks where source_id like '%:qa-server-%' order by source_id)");
    eq(landed, [`jellystat:qa-server-0 1:0:${bare(USER)} 1:99999999999999999999:${bare(movie)} 1`, `jellystat:qa-server-1 ${USER} ${movie} 1`, `jellystat:qa-server-2 1:2:${bare(USER)} 1:2:${bare(movie)} 1`,
      `jellystat:qa-server-3 1:3:${bare(USER)} ${movie} 1`, `streamystats:qa-server-ss 1:2:${bare(USER)} 1:2:${bare(movie)} 1`].join(' | '), 'each play is the first server’s: the id as the file wrote it, behind finstats’ own number');
    eq(sql("select count(*) from playbacks where server_id <> 1 or user_id not glob '1:?*' or item_id not glob '1:?*'"), '0', 'a play of a server finstats does not follow, or of none');
    // The one row that named him as finstats itself does is his, and only that one: an id may pass this way twice.
    eq(samsPlays(), before.plays + 1, 'sam’s own history gained what was said to be another server’s');
    // Streamystats' file brings the people it names, as it always has: whoever it made is the first server's too, the id as
    // the file wrote it behind finstats' own number, and is not sam.
    const made = people().split(' ').filter((id) => !before.people.split(' ').includes(id));
    eq(made.filter((id) => id !== `1:2:${bare(USER)}`), [], 'somebody was made under another server, or under none');
    eq(sql("select count(*) from users where id not glob '1:?*'"), '0', 'a person of a server finstats does not follow');
    // Asked about as another server's, the film is not there: nothing answers for a server finstats does not follow.
    for (const p of [`/api/items/2:${bare(movie)}?days=0`, `/api/users/2:${bare(USER)}?days=0`, `/api/img/item/2:${bare(movie)}`]) eq((await call(p, { raw: true })).status, 404, p);
    eq((await ok(`/api/activity?days=0&per_page=5&user_id=2:${bare(USER)}`)).total, 0, 'plays asked for by another server’s sam');
  } finally {
    const there = before.people.split(' ').map((id) => `'${id}'`).join(',');
    execFileSync('sqlite3', [process.env.QA_DB, `DELETE FROM playbacks WHERE source_id LIKE '%:qa-server-%'; DELETE FROM users WHERE id NOT IN (${there});`]);
  }
});
function ssWatchedByServer2() {
  return { id: 'qa-server-ss', userName: 'sam', itemName: 'Named with a server', playDuration: 900, startTime: '2025-05-06T20:00:00.000Z', endTime: '2025-05-06T20:20:00.000Z', lastActivityDate: '2025-05-06T20:20:10.000Z',
    runtimeTicks: 12000000000, positionTicks: 9000000000, percentComplete: 75, completed: false, isPaused: false, isActive: true, isInferred: false, playMethod: 'DirectPlay', rawData: { sessionKey: 'sid:qa' } };
}

// ---------------------------------------------------------------- deleting a play
section('Deleting a play');
await check('a manager moves a finished play to the trash and back: it leaves history and its group, comes back to both, and each move is audited', async () => {
  // Two people watching one film together, imported: same end, same length, so the same start, and a group after the import.
  const at = new Date(Date.UTC(2025, 6, 10, 21, 0, 0)).toISOString();
  const row = (id, user, name) => ({ Id: id, UserId: user, UserName: name, NowPlayingItemId: movie, NowPlayingItemName: 'Deleted together',
    ActivityDateInserted: at, PlaybackDuration: '3600', PlayMethod: 'DirectPlay', OriginalContainer: 'mkv' });
  const file = jellystat([row('qa-del-admin', ADMIN, 'alex'), row('qa-del-user', USER, 'sam')]);
  const { task } = await importFile(file);
  eq(task.state, 'ok', task.error);
  const id = sql("select id from playbacks where source_id = 'jellystat:qa-del-admin'");
  const companion = sql("select id from playbacks where source_id = 'jellystat:qa-del-user'");
  assert(id && companion, 'the two plays were not imported');
  eq(sql(`select group_concat(user_id || ' ' || item_id, ' | ') from (select * from playbacks where id in (${id}, ${companion}) order by source_id)`), `${ADMIN} ${movie} | ${USER} ${movie}`, 'the two are kept under the ids finstats keeps');
  const group = sql(`select group_id from playbacks where id = ${id}`);
  assert(group && group === sql(`select group_id from playbacks where id = ${companion}`), `not grouped together: ${group}`);
  execFileSync('sqlite3', [process.env.QA_DB, `INSERT INTO playback_events(playback_id, at, kind, position_s) VALUES (${id}, 1, 'pause', 60), (${id}, 2, 'resume', 60)`]);
  const audited = (kind) => Number(sql(`select count(*) from audit where kind = '${kind}' and target = '${id}'`));
  const put = (deleted, opts = {}) => call(`/api/activity/${id}`, { method: 'PUT', body: { deleted }, ...opts });

  // There is no DELETE any more: a play is moved, never removed at once.
  eq((await call(`/api/activity/${id}`, { method: 'DELETE' })).status, 405, 'DELETE still answers');
  eq((await put(true, { as: 'user' })).status, 403, 'somebody without manage moved a play to the trash');
  eq(sql(`select ifnull(deleted_at, 'here') from playbacks where id = ${id}`), 'here', 'a refused move moved it');
  const before = Math.floor(Date.now() / 1000);
  const r = await put(true);
  eq(r.status, 200, r.text);
  hasKeys(r.json, ['ok', 'id', 'deleted', 'deleted_at', 'purge_at']);
  eq([r.json.deleted, r.json.id], [true, Number(id)]);
  assert(r.json.deleted_at >= before && r.json.purge_at === r.json.deleted_at + 30 * 86400, `deleted ${r.json.deleted_at}, purged ${r.json.purge_at}`);
  // Out of history, still in the database, with its timeline, for the undo.
  eq((await call(`/api/activity/${id}`)).status, 404, 'a play in the trash still answers as history');
  eq(sql(`select count(*) from playback_events where playback_id = ${id}`), '2', 'the timeline went before the thirty days');
  eq(sql(`select ifnull(group_id, 'none') from playbacks where id = ${companion}`), 'none', 'the companion is still in a group of one');
  eq(audited('play_deleted'), 1, 'not audited');
  const audit = JSON.parse(sql(`select json_object('user', user_id, 'detail', json(detail)) from audit where kind = 'play_deleted' and target = '${id}'`));
  eq([audit.user, audit.detail.title, audit.detail.user, audit.detail.started_at], [ADMIN, 'Deleted together', 'alex', Math.floor(Date.parse(at) / 1000) - 3600], 'the audit row');
  // Asked again it is already there: nothing moves, nothing is audited, and the thirty days do not start again.
  const again = await put(true); eq(again.status, 200); eq(again.json.deleted_at, r.json.deleted_at, 'a second delete moved the date');
  eq(audited('play_deleted'), 1, 'a delete of what was already deleted was audited');
  // The same file imported again does not bring it back as a visible duplicate.
  const reimport = await importFile(file);
  eq(reimport.task.result.plays_imported, 0, 'importing the file again brought the play back');
  eq((await call(`/api/activity/${id}`)).status, 404);
  // Listed in the trash, scoped like the list, with when it goes for good.
  const trash = await ok(`/api/activity?deleted=1&days=0&q=${encodeURIComponent('Deleted together')}`);
  const listed = trash.rows.find((x) => x.id === Number(id));
  assert(listed && listed.purge_at === r.json.purge_at, `the trash does not list it with its purge date: ${JSON.stringify(trash.rows.map((x) => [x.id, x.purge_at]))}`);
  assert(!(await ok(`/api/activity?days=0&q=${encodeURIComponent('Deleted together')}`)).rows.some((x) => x.id === Number(id)), 'the play is still in the list of plays');
  assert(!(await ok(`/api/activity?deleted=1&days=0`, { as: 'user' })).rows.some((x) => x.user_id !== USER), 'somebody else\'s trash reached a person who may not see everyone');
  // Back, by the same PUT: into history and into its group.
  eq((await put(false, { as: 'user' })).status, 403, 'somebody without manage restored a play');
  const back = await put(false);
  eq(back.status, 200, back.text);
  eq([back.json.deleted, back.json.deleted_at, back.json.purge_at], [false, null, null]);
  eq((await call(`/api/activity/${id}`)).status, 200, 'the restored play does not answer');
  eq(sql(`select group_id from playbacks where id = ${companion}`), sql(`select group_id from playbacks where id = ${id}`), 'the evening is not together again');
  eq(audited('play_undeleted'), 1, 'the undo is not audited as its own kind');
  // Restoring what is not in the trash, a play that never was, and a word for an id.
  eq((await put(false)).status, 404, 'a play that is not in the trash was restored');
  eq((await call('/api/activity/999999999', { method: 'PUT', body: { deleted: true } })).status, 404);
  assert([400, 404].includes((await call('/api/activity/abc', { method: 'PUT', body: { deleted: true } })).status), 'a word for an id');
  eq((await call(`/api/activity/${id}`, { method: 'PUT', body: { deleted: 'yes' } })).status >= 400, true, 'a state that is not a yes or a no');
  // A play still being recorded is not moved: the collector would write it straight back, half.
  const live = sql('select id from playbacks where active = 1 limit 1');
  assert(live, 'nothing is playing on the pretend Jellyfin, so a live play cannot be tried');
  eq((await call(`/api/activity/${live}`, { method: 'PUT', body: { deleted: true } })).status, 404, 'a live play was moved to the trash');
  execFileSync('sqlite3', [process.env.QA_DB, `DELETE FROM playbacks WHERE id IN (${id}, ${companion})`]);
});

// ---------------------------------------------------------------- the other tracker
section('Importing a Streamystats backup');
// Two kinds of row, told apart only by their timestamps: `startTime` < `endTime` is a play
// Streamystats watched, and the first is the real start; `startTime` == `endTime` is one it took
// from Jellystat, and that single moment is the *end*.
const ssWatched = (over) => ({
  id: 'qa-ss-watched', userId: USER, userName: 'sam', itemId: movie, itemName: 'Watched by Streamystats',
  playDuration: 900, startTime: '2025-06-02T20:00:00.000Z', endTime: '2025-06-02T20:20:00.000Z',
  lastActivityDate: '2025-06-02T20:20:10.000Z', runtimeTicks: 12000000000, positionTicks: 9000000000,
  percentComplete: 75, completed: false, isPaused: false, isActive: true, isInferred: false,
  playMethod: 'DirectPlay', mediaSourceId: movie, rawData: { sessionKey: 'sid:qa' }, ...over,
});
const ssFromJellystat = (over) => ({
  id: 'qa-ss-from-js', userId: USER, userName: 'sam', itemId: movie, itemName: 'Taken from Jellystat',
  playDuration: 900, startTime: '2025-06-03T21:15:00.000Z', endTime: '2025-06-03T21:15:00.000Z',
  lastActivityDate: '2025-06-03T21:15:00.000Z', runtimeTicks: null, positionTicks: 12345,
  isActive: true, isInferred: false, playMethod: 'DirectPlay',
  rawData: { ActivityDateInserted: '2025-06-03T21:15:00.000Z', NowPlayingItemId: movie, PlaybackDuration: '900', OriginalContainer: 'mkv' }, ...over,
});
const ssMarkedWatched = () => ({
  id: 'inferred:mark-watched:1:qa', userId: USER, userName: 'sam', itemId: movie, itemName: 'Never actually played',
  playDuration: 7200, startTime: '2025-06-04T09:00:00.000Z', endTime: '2025-06-04T09:00:00.000Z',
  isInferred: true, isActive: false, rawData: { source: 'mark-watched' },
});
// Jellyfin's own ids in the file, as in a Jellystat one (see `jellystat` above).
const streamystats = (sessions) => new TextEncoder().encode(bareIds(JSON.stringify({
  exportInfo: { timestamp: '2025-06-05T00:00:00.000Z', serverName: 'QA', version: 'streamystats', exportType: 'backup' },
  counts: { sessions: sessions.length }, server: { id: 1, name: 'QA' }, sessions, hiddenRecommendations: [],
})));
const importSs = async (body, opts = {}) => {
  const r = await call('/api/import/streamystats', { method: 'POST', body, ...opts });
  if (r.status !== 202) return { posted: r, task: null };
  return { posted: r, task: await waitForTask('import_streamystats') };
};
const dropSs = () => execFileSync('sqlite3', [process.env.QA_DB, "DELETE FROM playbacks WHERE source = 'streamystats' OR source_id LIKE 'jellystat:qa-%'"]);

await check('a Streamystats import is for managers, and an empty upload is refused at once', async () => {
  eq((await call('/api/import/streamystats', { as: 'user', method: 'POST', body: streamystats([]) })).status, 403);
  eq((await call('/api/import/streamystats', { as: null, method: 'POST', body: streamystats([]) })).status, 401);
  const empty = await call('/api/import/streamystats', { method: 'POST', body: new Uint8Array(0) });
  eq(empty.status, 400, empty.text);
  assert(/empty/i.test(empty.json.error), empty.json.error);
});

await check('a file from somewhere else is explained, by name where it can be, and changes nothing', async () => {
  const before = sql('select count(*) from playbacks');
  for (const [body, why, expect] of [
    [new TextEncoder().encode('hello, this is not a backup\n'), 'plain text', /Streamystats/i],
    [new TextEncoder().encode('{"hello": 1}'), 'JSON of the wrong shape', /Streamystats/i],
    [new TextEncoder().encode('\u0000\u0001\u0002binary rubbish'), 'binary', /Streamystats/i],
    // The other tracker's file in the wrong card: say which card it goes in.
    [jellystat([{ Id: 'qa-wrong-card', UserId: USER, NowPlayingItemId: movie, ActivityDateInserted: '2025-06-01T00:00:00Z', PlaybackDuration: '60' }]), 'a Jellystat backup', /Jellystat/],
    [new TextEncoder().encode('{"sessions": [ {"id": "x", broken'), 'a damaged file', /Streamystats/i],
  ]) {
    const { posted, task } = await importSs(body);
    eq(posted.status, 202, `${why}: ${posted.text.slice(0, 80)}`);
    eq(task.state, 'error', `${why} was accepted`);
    assert(expect.test(task.error || ''), `${why}: ${task.error}`);
    assert(task.error.length < 300 && !/panicked|src\/[a-z_]+\.rs/.test(task.error), `${why}: ${task.error}`);
  }
  eq(sql('select count(*) from playbacks'), before, 'a refused file still wrote something');
});

await check('each kind of row is dated by what its own timestamps mean', async () => {
  dropSs();
  const { task } = await importSs(streamystats([ssWatched(), ssFromJellystat(), ssMarkedWatched()]));
  eq(task.state, 'ok', task.error);
  eq(task.result.sessions_read, 3);
  eq(task.result.plays_imported, 2, 'the row that was only marked watched was imported');
  eq(task.result.marked_watched, 1);
  eq(sql("select group_concat(distinct user_id || ' ' || item_id) from playbacks where source = 'streamystats'"), `${USER} ${movie}`, 'the file named them as Jellyfin does; both plays are kept under the ids finstats keeps');
  // Watched by Streamystats: its own start, kept, and 900 s of a 1,200 s window actually running.
  const watched = Date.UTC(2025, 5, 2, 20, 0, 0) / 1000;
  eq(Number(sql("select started_at from playbacks where source_id = 'streamystats:qa-ss-watched'")), watched);
  eq(Number(sql("select ended_at from playbacks where source_id = 'streamystats:qa-ss-watched'")), watched + 1200);
  eq(Number(sql("select duration_s from playbacks where source_id = 'streamystats:qa-ss-watched'")), 900);
  // It kept a real position in a real runtime, so completion is where playback stopped.
  eq(Number(sql("select position_s from playbacks where source_id = 'streamystats:qa-ss-watched'")), 900);
  // Taken from Jellystat: one moment, and it is the *end*. Reading it as a start would put this
  // evening fifteen minutes into the future.
  const ended = Date.UTC(2025, 5, 3, 21, 15, 0) / 1000;
  eq(Number(sql("select started_at from playbacks where source_id = 'streamystats:qa-ss-from-js'")), ended - 900);
  eq(Number(sql("select ended_at from playbacks where source_id = 'streamystats:qa-ss-from-js'")), ended);
  // Jellystat's position is the one it happened to catch, with no runtime to be a position in.
  eq(sql("select position_s from playbacks where source_id = 'streamystats:qa-ss-from-js'"), '');
  // The same file again is recognised by its own ids.
  const twice = await importSs(streamystats([ssWatched(), ssFromJellystat(), ssMarkedWatched()]));
  eq(twice.task.result.plays_imported, 0, 'the same file imported twice');
  eq(twice.task.result.plays_skipped, 2);
  dropSs();
});

await check('an evening both trackers kept is not counted twice, in either order', async () => {
  dropSs();
  const before = Number(sql('select count(*) from playbacks'));
  // Jellystat first: it kept only the end of a play that ran 900 s.
  const at = new Date(Date.UTC(2025, 5, 6, 20, 30, 0)).toISOString();
  const js = await importFile(jellystat([{ Id: 'qa-both-1', UserId: USER, UserName: 'sam', NowPlayingItemId: movie,
    NowPlayingItemName: 'One evening', ActivityDateInserted: at, PlaybackDuration: '900', PlayMethod: 'DirectPlay', OriginalContainer: 'mkv' }]));
  eq(js.task.result.plays_imported, 1, js.task.error);
  eq(sql("select user_id || ' ' || item_id from playbacks where source_id = 'jellystat:qa-both-1'"), `${USER} ${movie}`, 'the play both trackers are held against is not kept as finstats keeps one');
  // Now Streamystats' own record of the same evening: a different id, and a start five minutes
  // earlier because the viewer paused, which is exactly why the *ends* are what must match.
  const ends = Date.UTC(2025, 5, 6, 20, 30, 0) / 1000;
  const ss = await importSs(streamystats([ssWatched({
    id: 'qa-both-2', playDuration: 900,
    startTime: new Date((ends - 1200) * 1000).toISOString(), endTime: new Date(ends * 1000).toISOString(),
  })]));
  eq(ss.task.state, 'ok', ss.task.error);
  eq(ss.task.result.plays_imported, 0, 'the same evening was imported from both trackers');
  eq(ss.task.result.plays_skipped, 1);
  eq(Number(sql('select count(*) from playbacks')), before + 1);
  // And a genuinely different viewing of the same film, days later, is still its own play.
  const later = await importSs(streamystats([ssWatched({ id: 'qa-both-3', startTime: '2025-06-09T20:00:00.000Z', endTime: '2025-06-09T20:20:00.000Z' })]));
  eq(later.task.result.plays_imported, 1, 'a separate viewing was swallowed as a duplicate');
  eq(Number(sql('select count(*) from playbacks')), before + 2);
  dropSs();
});

await check('an import reading a big file of lines it does not know keeps nobody else from writing meanwhile', async () => {
  // The write lock was taken before the first line was read, so a valid head and gigabytes of anything else held every
  // other write (the collector, sign-ins, a person's own) waiting until the file was read to the end (fifth pass #6).
  const head = Buffer.from(JSON.stringify({ type: 'table', table: 'jf_users' }) + '\n');
  const junk = Buffer.from(JSON.stringify({ type: 'x', n: new Array(2000).fill(0) }) + '\n');
  const body = Buffer.concat([head, ...new Array(Math.ceil((300 << 20) / junk.length)).fill(junk)]);
  const posted = await call('/api/import/jellystat', { method: 'POST', body });
  eq(posted.status, 202, posted.text);
  const slowest = [];
  for (;;) {
    const t = (await ok('/api/tasks')).tasks.find((x) => x.id === 'import');
    if (t && t.state !== 'running' && t.finished_at) { eq(t.state, 'ok', t.error); break; }
    const t0 = Date.now();
    eq((await call('/api/me/welcomed', { as: 'user', method: 'PUT' })).status, 200, 'a write beside the import');
    slowest.push(Date.now() - t0);
    await new Promise((r) => setTimeout(r, 100));
  }
  const worst = Math.max(...slowest);
  assert(worst < 1000, `a write beside the import waited ${worst} ms`);
  assert(slowest.length >= 3, `the import was over before anything could be written beside it (${slowest.length} tries)`);
  return `${slowest.length} writes, the slowest ${worst} ms`;
});

await check('one import at a time, whichever tracker it is', async () => {
  // A big enough file that the first is still going when the second arrives.
  const many = Array.from({ length: 4000 }, (_, i) => ssWatched({ id: `qa-ss-bulk-${i}`, startTime: new Date(Date.UTC(2025, 0, 1) + i * 60000).toISOString(), endTime: new Date(Date.UTC(2025, 0, 1) + i * 60000 + 600000).toISOString() }));
  const first = call('/api/import/streamystats', { method: 'POST', body: streamystats(many) });
  const second = await call('/api/import/jellystat', { method: 'POST', body: jellystat([]) });
  await first;
  const task = await waitForTask('import_streamystats');
  eq(task.state, 'ok', task.error);
  assert(second.status === 409 || second.status === 202, `a second import answered ${second.status}`);
  if (second.status === 202) await waitForTask('import');
  dropSs();
});

section('Importing a Tautulli backup');
// A Tautulli database as its backup holds one: invented people, the library's own titles, and the secrets the
// users table really carries, which nothing may ever repeat.
const tautulli = (sessions) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-tautulli-'));
  const file = path.join(dir, 'tautulli.db');
  const q = (v) => v == null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`;
  const rows = sessions.map((s, i) => {
    const id = i + 1, ref = s.ref || id;
    return `INSERT INTO session_history VALUES (${id}, ${ref}, ${s.start}, ${s.stop}, ${s.key}, ${s.user}, 'plexname', '192.168.1.10', ${s.paused || 0}, 'Living Room TV', 'Plex for LG', '8.40.0', 'webOS', 'MACHINE-QA', ${q(s.showKey)}, ${q(s.kind)}, ${s.offset || 0});
      INSERT INTO session_history_metadata VALUES (${id}, ${s.key}, ${q(s.showKey)}, ${q(s.title)}, ${q(s.show)}, ${q(s.episode)}, ${q(s.season)}, ${q(s.kind)}, ${q(s.year)}, ${s.duration || 0}, 'plex://qa/${id}', 0);
      INSERT INTO session_history_media_info VALUES (${id}, ${s.key}, ${q(s.decision || 'direct play')}, 'mkv', 8000, 1920, 1080, 'h264', 'SDR', 'eac3', 6, 'eng', 'direct play', 'direct play');`;
  }).join('\n');
  execFileSync('sqlite3', [file, `
    CREATE TABLE version_info (key TEXT UNIQUE, value TEXT); INSERT INTO version_info VALUES ('version', 'v2.18.2');
    CREATE TABLE users (id INTEGER PRIMARY KEY, user_id INTEGER UNIQUE, username TEXT, friendly_name TEXT, email TEXT, user_token TEXT, server_token TEXT);
    INSERT INTO users(user_id, username, friendly_name, email, user_token, server_token) VALUES
      (101, 'robin.plex', 'Robin', 'robin@example.com', 'QA-PLEX-TOKEN-1', 'QA-SERVER-TOKEN-1'),
      (102, 'kim.plex', 'Kim', 'kim@example.com', 'QA-PLEX-TOKEN-2', 'QA-SERVER-TOKEN-2'),
      (103, 'nobody.plex', NULL, 'nobody@example.com', 'QA-PLEX-TOKEN-3', 'QA-SERVER-TOKEN-3');
    CREATE TABLE session_history (id INTEGER PRIMARY KEY, reference_id INTEGER, started INTEGER, stopped INTEGER, rating_key INTEGER, user_id INTEGER,
      user TEXT, ip_address TEXT, paused_counter INTEGER, player TEXT, product TEXT, product_version TEXT, platform TEXT, machine_id TEXT,
      grandparent_rating_key INTEGER, media_type TEXT, view_offset INTEGER);
    CREATE TABLE session_history_metadata (id INTEGER PRIMARY KEY, rating_key INTEGER, grandparent_rating_key INTEGER, title TEXT, grandparent_title TEXT,
      media_index INTEGER, parent_media_index INTEGER, media_type TEXT, year INTEGER, duration INTEGER, guid TEXT, live INTEGER);
    CREATE TABLE session_history_media_info (id INTEGER PRIMARY KEY, rating_key INTEGER, transcode_decision TEXT, container TEXT, bitrate INTEGER,
      width INTEGER, height INTEGER, video_codec TEXT, video_dynamic_range TEXT, audio_codec TEXT, audio_channels INTEGER, audio_language_code TEXT,
      stream_video_decision TEXT, stream_audio_decision TEXT);
    ${rows}`]);
  const bytes = new Uint8Array(fs.readFileSync(file));
  fs.rmSync(dir, { recursive: true, force: true });
  return bytes;
};
const [tMovieName, tMovieYear] = sql(`select name, coalesce(production_year, '') from items where id = '${movie}'`).split('|');
const tSessions = () => [
  // Robin watches the library's film in two sittings, and a song: one play, and the song is not imported.
  { user: 101, kind: 'movie', key: 1, title: tMovieName, year: tMovieYear ? Number(tMovieYear) : null, start: 1748800000, stop: 1748800900, paused: 100, offset: 800000, duration: 6000000 },
  { user: 101, kind: 'movie', key: 1, title: tMovieName, year: tMovieYear ? Number(tMovieYear) : null, start: 1748801500, stop: 1748802100, offset: 1400000, duration: 6000000, ref: 1 },
  { user: 101, kind: 'track', key: 9, title: 'A Song', start: 1748803000, stop: 1748803200 },
  // Kim watched a film this server has never had; nobody.plex watched something too, and gets no wire.
  { user: 102, kind: 'movie', key: 2, title: 'A Film Nobody Here Has', year: 1999, start: 1748810000, stop: 1748815000, offset: 5000000, duration: 6000000, decision: 'transcode' },
  { user: 103, kind: 'movie', key: 1, title: tMovieName, start: 1748820000, stop: 1748820600 },
];
const dropTautulli = () => execFileSync('sqlite3', [process.env.QA_DB, "DELETE FROM playbacks WHERE source = 'tautulli'"]);
const board = async () => (await ok('/api/import/tautulli')).board;

await check('a Tautulli upload is for managers, and an empty or foreign file is refused and leaves nothing waiting', async () => {
  eq((await call('/api/import/tautulli', { as: 'user', method: 'POST', body: tautulli([]) })).status, 403);
  eq((await call('/api/import/tautulli', { as: null, method: 'POST', body: tautulli([]) })).status, 401);
  eq((await call('/api/import/tautulli', { as: 'user' })).status, 403, 'nor may anybody else look at a waiting board');
  const empty = await call('/api/import/tautulli', { method: 'POST', body: new Uint8Array(0) });
  eq(empty.status, 400, empty.text);
  for (const body of [new TextEncoder().encode('hello, this is not a backup\n'), jellystat([])]) {
    const r = await call('/api/import/tautulli', { method: 'POST', body });
    eq(r.status, 400, r.text);
    assert(/Tautulli/.test(r.json.error), r.json.error);
  }
  eq(await board(), null, 'a refused file waits for nothing');
});

await check('a Tautulli user row with no id is left off the board, and a board that cannot be drawn keeps no file', async () => {
  const altered = (sqlText) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-tautulli-alt-'));
    const file = path.join(dir, 'tautulli.db');
    fs.writeFileSync(file, tautulli(tSessions()));
    execFileSync('sqlite3', [file, sqlText]);
    const bytes = new Uint8Array(fs.readFileSync(file));
    fs.rmSync(dir, { recursive: true, force: true });
    return bytes;
  };
  const ghost = await call('/api/import/tautulli', { method: 'POST',
    body: altered("INSERT INTO users(user_id, username, friendly_name, user_token) VALUES (NULL, 'ghost', 'Ghost', 'QA-GHOST-TOKEN');") });
  eq(ghost.status, 200, ghost.text);
  eq(ghost.json.board.plex_users.map((u) => u.id).sort(), [101, 102, 103], 'a user with no id was put on the board');
  eq((await call('/api/import/tautulli', { method: 'DELETE' })).status < 300, true, 'the waiting board could not be cancelled');
  // A users table the board cannot read: refused, and the file, Plex tokens and all, is not kept.
  const broken = await call('/api/import/tautulli', { method: 'POST',
    body: altered('ALTER TABLE users RENAME TO users_old; CREATE TABLE users (id INTEGER PRIMARY KEY, user_id INTEGER, user_token TEXT); INSERT INTO users(user_id, user_token) VALUES (101, \'QA-TOKEN\');') });
  eq(broken.status, 400, broken.text);
  eq(await board(), null, 'a refused file waits for nothing');
  eq(fs.readdirSync(process.env.QA_DATA).filter((f) => /tautulli/i.test(f)), [], 'the refused backup was left in the data folder');
});

await check('an upload answers with the board (Plex users and Jellyfin users) and never a Plex token or address', async () => {
  const r = await call('/api/import/tautulli', { method: 'POST', body: tautulli(tSessions()) });
  eq(r.status, 200, r.text);
  const b = r.json.board;
  eq(b.plex_users.map((u) => [u.id, u.name, u.plays]), [[102, 'Kim', 1], [103, 'nobody.plex', 1], [101, 'Robin', 1]], 'by name; a viewing of two sittings is one; a song is not counted');
  hasKeys(b.jellyfin_users[0], ['id', 'name', 'has_image']);
  eq(b.jellyfin_users.length, Number(sql('select count(*) from users where removed = 0')));
  eq(b.jellyfin_users.map((u) => u.id).sort(), sql('select id from users where removed = 0 order by id').split('\n'), 'the people to wire to, by the ids finstats keeps');
  for (const secret of ['QA-PLEX-TOKEN', 'QA-SERVER-TOKEN', '@example.com', 'user_token', 'email'])
    assert(!r.text.includes(secret), `the board said ${secret}`);
  eq(JSON.stringify(await board()), JSON.stringify(b), 'and it is still waiting when the page is opened again');
});

await check('the wires are checked before anything is imported', async () => {
  for (const [wires, why] of [[[], 'no wire'], [[{ plex_user_id: 101, jellyfin_user_id: ADMIN }, { plex_user_id: 101, jellyfin_user_id: USER }], 'one Plex user twice'],
    [[{ plex_user_id: 101, jellyfin_user_id: 'nobody-here' }], 'a Jellyfin user this server lacks'], [[{ plex_user_id: 999, jellyfin_user_id: ADMIN }], 'a Plex user the backup lacks']]) {
    const r = await call('/api/import/tautulli/run', { method: 'POST', body: { wires } });
    eq(r.status, 400, `${why}: ${r.text}`);
  }
  eq((await call('/api/import/tautulli/run', { as: 'user', method: 'POST', body: { wires: [{ plex_user_id: 101, jellyfin_user_id: USER }] } })).status, 403);
  assert(await board(), 'the board is still waiting after refused wires');
  eq(Number(sql("select count(*) from playbacks where source = 'tautulli'")), 0);
});

await check('only wired people come in, several Plex users may go into one, and the upload is gone afterwards', async () => {
  const r = await call('/api/import/tautulli/run', { method: 'POST', body: { wires: [{ plex_user_id: 101, jellyfin_user_id: USER }, { plex_user_id: 102, jellyfin_user_id: USER }] } });
  eq(r.status, 202, r.text);
  const task = await waitForTask('import_tautulli');
  eq(task.state, 'ok', task.error);
  eq([task.result.plays_imported, task.result.not_wired, task.result.other_media, task.result.users_wired], [2, 1, 1, 2]);
  const rows = sql("select user_id || ':' || item_id || ':' || duration_s from playbacks where source = 'tautulli' order by started_at").split('\n');
  eq(rows, [`${USER}:${movie}:1400`, `${USER}:1:plex:2:5000`], 'the film on the server is attached; one it never had is kept by name, under its server like every id');
  eq(await board(), null, 'the uploaded file, Plex tokens and all, is gone');
  eq(fs.readdirSync(process.env.QA_DATA).filter((f) => /tautulli/i.test(f)), [], 'nothing of it is left in the data folder');
  // The same backup again is the same plays.
  eq((await call('/api/import/tautulli', { method: 'POST', body: tautulli(tSessions()) })).status, 200);
  eq((await call('/api/import/tautulli/run', { method: 'POST', body: { wires: [{ plex_user_id: 101, jellyfin_user_id: USER }] } })).status, 202);
  const again = await waitForTask('import_tautulli');
  eq([again.result.plays_imported, again.result.plays_skipped], [0, 1]);
  dropTautulli();
});

await check('a board can be put away without importing, and then there is nothing to run', async () => {
  eq((await call('/api/import/tautulli', { method: 'POST', body: tautulli(tSessions()) })).status, 200);
  eq((await call('/api/import/tautulli', { method: 'DELETE' })).status, 200);
  eq(await board(), null);
  eq(fs.readdirSync(process.env.QA_DATA).filter((f) => /tautulli/i.test(f)), []);
  const r = await call('/api/import/tautulli/run', { method: 'POST', body: { wires: [{ plex_user_id: 101, jellyfin_user_id: USER }] } });
  eq(r.status, 409, r.text);
});

section('Titles the library does not have, and locating them');
const [lMovieName, lMovieYear] = sql(`select name, coalesce(production_year, '') from items where id = '${movie}'`).split('|');
const otherMovie = sql(`select id from items where type = 'Movie' and removed = 0 and id <> '${movie}' order by name desc limit 1`);
const otherName = sql(`select name from items where id = '${otherMovie}'`);
const writeDb = (q) => execFileSync('sqlite3', [process.env.QA_DB, q], { encoding: 'utf8' });
const missingPlay = () => writeDb(`INSERT INTO playbacks(source, source_id, user_id, user_name, item_id, item_name, item_type, started_at, ended_at, duration_s)
  VALUES ('jellystat', 'jellystat:qamissing1', '${USER}', 'sam', '1:qamissing1', '${(lMovieName + ' - The Extended Edition' + (lMovieYear ? ` (${lMovieYear})` : '')).replace(/'/g, "''")}', 'Movie', 1700000000, 1700003600, 3600)`);
const dropMissing = () => writeDb("DELETE FROM playbacks WHERE source_id = 'jellystat:qamissing1'; DELETE FROM located WHERE from_id = '1:qamissing1'");

await check('only a manager who sees everyone sees what the library is missing, or says where it is', async () => {
  eq((await call('/api/library/missing', { as: 'user' })).status, 403);
  eq((await call('/api/library/missing', { as: null })).status, 401);
  eq((await call('/api/library/locate', { as: 'user', method: 'POST', body: { from: 'qamissing1', to: movie } })).status, 403);
  // The list is everybody's plays of titles the library lost: what somebody else watched is see_everyone's, as everywhere.
  const grantUser = async (keys) => eq((await call(`/api/permissions/users/${USER}`, { method: 'PUT', body: { permissions: keys } })).status, 200);
  try {
    await grantUser(['sign_in', 'manage']);
    eq((await call('/api/library/missing', { as: 'user' })).status, 403, 'manage alone read everybody’s lost titles');
    eq((await call('/api/library/missing/qamissing1/candidates', { as: 'user' })).status, 403);
    eq((await call('/api/library/locate', { as: 'user', method: 'POST', body: { from: 'qamissing1', to: movie } })).status, 403);
    await grantUser(['sign_in', 'manage', 'see_everyone']);
    eq((await call('/api/library/missing', { as: 'user' })).status, 200, 'manage and see_everyone together');
  } finally { await grantUser(['sign_in']); }
});

await check('a title known by a longer name is listed with the library’s title as its likeliest place, and anything can be searched for', async () => {
  missingPlay();
  try {
    const list = (await ok('/api/library/missing')).missing;
    const m = list.find((x) => x.id === '1:qamissing1');
    assert(m, 'the play’s title is not listed as missing');
    hasKeys(m, ['id', 'item_type', 'name', 'plays', 'last_at', 'sources', 'suggestions']);
    eq([m.item_type, m.plays, m.sources], ['Movie', 1, ['jellystat']]);
    eq(m.suggestions[0] && m.suggestions[0].id, movie, `suggested ${JSON.stringify(m.suggestions.slice(0, 2))}`);
    assert(!list.some((x) => x.id === movie), 'a title the library has is listed as missing');
    const found = (await ok(`/api/library/missing/qamissing1/candidates?q=${encodeURIComponent(otherName)}`)).candidates;
    eq(found[0] && found[0].id, otherMovie, 'a typed search finds what was typed');
  } finally { dropMissing(); }
});

await check('a located title takes its plays, leaves the list, and a wrong kind or an unknown id is refused', async () => {
  missingPlay();
  try {
    eq((await call('/api/library/locate', { method: 'POST', body: { from: 'qamissing1', to: series } })).status, 400, 'a film located as a show');
    eq((await call('/api/library/locate', { method: 'POST', body: { from: 'qamissing1', to: 'no-such-title' } })).status, 404);
    eq((await call('/api/library/locate', { method: 'POST', body: { from: movie, to: otherMovie } })).status, 404, 'a title the library has is not missing');
    const r = await call('/api/library/locate', { method: 'POST', body: { from: 'qamissing1', to: movie } });
    eq(r.status, 200, r.text);
    eq(r.json.moved, 1);
    eq(sql("select item_id from playbacks where source_id = 'jellystat:qamissing1'"), movie);
    eq(sql("select group_concat(from_id || ' > ' || to_id) from located where from_id like '%qamissing1'"), `1:qamissing1 > ${movie}`, 'where it went is remembered once, under the ids finstats keeps');
    assert(!(await ok('/api/library/missing')).missing.some((x) => String(x.id).includes('qamissing1')), 'still listed after locating');
    eq(sql("select count(*) from audit where kind = 'title_located' and target = '1:qamissing1'"), '1', 'the audit log says who located it, by the id it is kept under though it was asked without its server');
  } finally { dropMissing(); }
});

section('Everything in a library');
await check('a library lists every title in it, by name, sixty at a time, for anyone signed in', async () => {
  const lib = sql("select library_id from items where type in ('Movie', 'Series') and removed = 0 group by 1 order by count(*) desc limit 1");
  const want = Number(sql(`select count(*) from items where library_id = '${lib}' and removed = 0 and type in ('Movie', 'Series', 'MusicAlbum', 'MusicVideo', 'Video', 'Book', 'AudioBook')`));
  const d = await ok(`/api/libraries/${lib}/titles`, { as: 'user' });
  eq(d.total, want, 'every title, for a viewer too');
  const names = d.items.map((i) => i.name);
  eq(names, [...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })), 'by name');
  hasKeys(d.items[0], ['id', 'name', 'type', 'year', 'date_created', 'has_image', 'image_item_id', 'size_bytes', 'episodes']);
  assert(d.items.every((i) => !['Episode', 'Season', 'Audio'].includes(i.type)), 'an episode, a season or a track is listed as a title');
  const newest = await ok(`/api/libraries/${lib}/titles?sort=added&dir=desc`);
  eq(newest.items[0].id, sql(`select id from items where library_id = '${lib}' and removed = 0 and type in ('Movie', 'Series', 'MusicAlbum', 'MusicVideo', 'Video', 'Book', 'AudioBook') order by date_created desc, name collate nocase limit 1`), 'newest first');
  const word = names[0].split(/\s+/)[0];
  const found = await ok(`/api/libraries/${lib}/titles?q=${encodeURIComponent(word)}`);
  assert(found.items.length && found.items.every((i) => i.name.toLowerCase().includes(word.toLowerCase())), `searching ${word}`);
  eq((await call(`/api/libraries/${lib}/titles`, { as: null })).status, 401);
});

section('finui');
await check('finui’s styles are one stylesheet: the tokens, the fonts, the reset and every component, compressed, revalidated', async () => {
  const r = await fetch(`${BASE}/assets/finui.css`, { headers: { 'Accept-Encoding': 'gzip, br' } });
  eq(r.status, 200);
  assert(/^text\/css/.test(r.headers.get('content-type')), r.headers.get('content-type'));
  eq(r.headers.get('cache-control'), 'private, no-cache', 'revalidated, and private: it is in the look of whoever asks');
  assert(r.headers.get('etag'), 'no ETag');
  const css = await r.text();
  assert(css.startsWith('/* FinUI'), css.slice(0, 80));
  for (const part of ['--accent: light-dark(', '@font-face', ':focus-visible']) assert(css.includes(part), `finui.css has no ${part}`);
  const app = await (await fetch(`${BASE}/assets/app.css`)).text();
  assert(!app.includes('--accent: light-dark('), 'the tokens are still in app.css too');
  for (const page of ['/', '/u/nothing-here']) {
    const html = await (await fetch(BASE + page)).text();
    if (page === '/') assert(html.indexOf('/assets/finui.css') > -1 && html.indexOf('/assets/finui.css') < html.indexOf('/assets/app.css'), 'index.html links finui.css before app.css');
  }
});
await check('FinMotion is worn by everyone: finmotion.css is its registry’s stylesheets in order, one file for all, linked between finui.css and app.css', async () => {
  const dir = path.resolve(process.env.FINMOTION_DIR || path.join(BESIDE, 'finmotion'));
  const reg = JSON.parse(fs.readFileSync(path.join(dir, 'registry.json'), 'utf8'));
  const sheets = [...reg.foundation, ...[...reg.parts, ...(reg.components || [])].flatMap((p) => p.files)].filter((f) => f.endsWith('.css'));
  const r = await fetch(`${BASE}/assets/finmotion.css`, { headers: { 'Accept-Encoding': 'gzip, br' } });
  eq(r.status, 200);
  assert(/^text\/css/.test(r.headers.get('content-type')), r.headers.get('content-type'));
  eq(r.headers.get('cache-control'), 'no-cache', 'revalidated, and the same for everybody: nothing private in it');
  assert(r.headers.get('content-encoding'), 'sent uncompressed to a browser that asked for gzip');
  const css = await r.text();
  assert(css.startsWith('/* FinMotion'), css.slice(0, 80));
  let at = 0;
  for (const f of sheets) {
    const i = css.indexOf(fs.readFileSync(path.join(dir, f), 'utf8').trim(), at);
    assert(i >= at, `${f}: not in finmotion.css, or out of the registry’s order`);
    at = i;
  }
  const before = (await ok('/api/me/appearance')).finui_preset;
  try {
    eq((await call('/api/me/appearance', { method: 'PUT', body: { finui_preset: '0101' } })).status, 200);
    // A person's look is FinUI's preset, and FinMotion reads its pace from that: its own file is one for all.
    eq((await call('/assets/finmotion.css', { as: 'admin', raw: true })).headers.get('etag'), r.headers.get('etag'), 'finmotion.css differs by who asks');
  } finally { await call('/api/me/appearance', { method: 'PUT', body: { finui_preset: before || '' } }); }
  const html = await (await fetch(BASE + '/')).text();
  const [ui, mo, app] = ['finui.css', 'finmotion.css', 'app.css'].map((f) => html.indexOf(`/assets/${f}`));
  assert(ui > -1 && ui < mo && mo < app, 'index.html links finui.css, then finmotion.css, then app.css');
  // main.js loads a layout: FinStats' own starts FinMotion (what it wears it names, `fm-tabs__line` among it); Simple mode
  // is still by design and loads nothing of it, not with the pages it fetches when they are opened either.
  const of = await layouts(), moves = async (entry, how) => [...await scripts(entry, how)].filter(([, code]) => /fm-tabs__line|--fm-pace/.test(code)).map(([at]) => at);
  assert((await moves(of.finstats)).length, 'the FinStats layout does not load FinMotion');
  eq(await moves(of.simple, { fetched: true }), [], 'Simple mode loads FinMotion');
});

// The welcome is once a person, held by the server: whoever has been through it on one browser is not asked on the next,
// and marking it is the caller's own and nobody else's.
await check('the welcome is a person’s, kept in the database, and marked by them alone', async () => {
  execFileSync('sqlite3', [process.env.QA_DB, `DELETE FROM welcomed WHERE user_id = '${process.env.USER_ID}'`]);
  eq((await ok('/api/auth/me', { as: 'user' })).user.welcomed, false, 'somebody never welcomed says welcomed');
  eq((await ok('/api/auth/me')).user.welcomed, true, 'the seed’s administrator is welcomed');
  for (let i = 0; i < 2; i++) eq((await call('/api/me/welcomed', { as: 'user', method: 'PUT' })).json, { welcomed: true });
  eq((await ok('/api/auth/me', { as: 'user' })).user.welcomed, true, 'the welcome was not kept');
  const rows = (await ok('/api/audit?kind=welcomed')).rows.filter((r) => r.target === process.env.USER_ID);
  eq(rows.length, 1, 'a welcome marked twice is one audit entry');
  eq((await call('/api/me/welcomed', { as: null, method: 'PUT' })).status, 401);
});

// Every asset is sent no-cache with an ETag, so a browser asks again at every load: unless the answer is a 304, the
// ETag buys nothing and every stylesheet and module of the app comes down in full each time a tab is opened.
await check('an asset asked again with the ETag it was given answers 304 and no body, finui.css by the asker’s own look', async () => {
  const before = (await ok('/api/me/appearance')).finui_preset;
  try {
    eq((await call('/api/me/appearance', { method: 'PUT', body: { finui_preset: '0101' } })).status, 200);
    const assets = [['/assets/finui.css', 'admin'], ['/assets/finui.css', null], ['/assets/finmotion.css', null], ['/assets/app.css', null],
      ['/assets/js/main.js', null], ['/assets/finui/registry.json', null], ['/assets/fonts/inter-latin-wght-normal.woff2', null]];
    for (const [p, as] of assets) {
      const first = await call(p, { as, raw: true });
      await first.res.arrayBuffer();
      const etag = first.headers.get('etag');
      assert(etag, `${p}: no ETag`);
      const again = await call(p, { as, raw: true, headers: { 'If-None-Match': etag } });
      eq(again.status, 304, `${p} as ${as || 'nobody'}, asked with its own ETag`);
      eq((await again.res.arrayBuffer()).byteLength, 0, `${p}: a 304 with a body`);
      eq(again.headers.get('etag'), etag, `${p}: the 304 names the ETag it confirms`);
      eq(again.headers.get('cache-control'), first.headers.get('cache-control'), `${p}: the 304 keeps the caching rule`);
      if (p === '/assets/finui.css') eq(again.headers.get('vary'), 'Cookie', 'the 304 of one person’s look varies by cookie');
    }
    // One person's look confirmed to somebody else would keep the wrong stylesheet in a browser shared by two.
    const theirs = (await call('/assets/finui.css', { as: 'admin', raw: true })).headers.get('etag');
    eq((await call('/assets/finui.css', { as: null, raw: true, headers: { 'If-None-Match': theirs } })).status, 200, 'a person’s look, confirmed to somebody signed out');
    const app = (await call('/assets/app.css', { as: null, raw: true })).headers.get('etag');
    const asked = async (h) => (await call('/assets/app.css', { as: null, raw: true, headers: { 'If-None-Match': h } })).status;
    eq(await asked('"0000000000000000"'), 200, 'the ETag of another version');
    eq(await asked(`"0000000000000000", ${app}`), 304, 'its ETag among others');
    eq(await asked(`W/${app}`), 304, 'its ETag, weakened by a proxy that compressed it');
  } finally { await call('/api/me/appearance', { method: 'PUT', body: { finui_preset: before || '' } }); }
});

// A chunk's name says what is in it, so a browser keeps it for good and never asks again; the files that name the chunks
// keep their names, so they are asked about at every load, or a new version would never be seen.
await check('the scripts: every chunk has a name of its own and is kept for ever, the files a page names are asked about at every load, and one an update took away is a 404 nobody keeps', async () => {
  const entries = ['main', 'public', 'theme', 'update'].map((n) => `/assets/js/${n}.js`), chunks = new Set();
  for (const entry of entries) {
    const r = await call(entry, { as: null, raw: true });
    eq([r.status, r.headers.get('cache-control')], [200, 'no-cache'], entry);
    for (const at of (await scripts(entry, { fetched: true })).keys()) if (at !== entry) chunks.add(at);
  }
  assert(chunks.size > 10, `only ${chunks.size} chunks`);
  for (const at of chunks) {
    assert(/^\/assets\/js\/chunks\/[\w-]+-[A-Z0-9]{8}\.js$/.test(at), `${at}: a name that does not say what is in it`);
    const r = await call(at, { as: null, raw: true });
    eq([r.status, r.headers.get('cache-control')], [200, 'public, max-age=31536000, immutable'], at);
  }
  const gone = await call('/assets/js/chunks/app-AAAAAAAA.js', { as: null, raw: true });
  eq(gone.status, 404);
  assert(!/max-age=[1-9]|immutable/.test(gone.headers.get('cache-control') || ''), `a missing chunk is kept as missing: ${gone.headers.get('cache-control')}`);
  return `${chunks.size} chunks`;
});

await check('FinUI create lives in the FinUI repository only: finstats has no page of it and no stylesheet by code', async () => {
  for (const gone of ['/assets/finui-0101.css', '/assets/finui-0101.tokens.css', '/assets/finui/presets.json', '/assets/js/pages/create.js', '/assets/js/pages/finui.js',
    // Nor the sources of what is bundled, its own or the libraries'.
    '/assets/js/app.js', '/assets/js/app.tsx', '/assets/finui/core.js', '/assets/finui/components/ui/button.tsx', '/assets/finui/create/preset.ts', '/assets/finmotion/parts/index.ts']) eq((await fetch(BASE + gone)).status, 404, gone);
});

await check('the look of finstats is each person’s own FinUI preset: finui.css answers in the asker’s, as FinUI makes them, and nobody else’s', async () => {
  const finui = path.resolve(process.env.FINUI_DIR || path.join(BESIDE, 'finui'));
  const { decode, tokens } = await run(`export * from ${JSON.stringify(path.join(finui, 'create/preset'))};`);
  const presets = JSON.parse(fs.readFileSync(path.join(finui, 'create/presets.json'), 'utf8'));
  const cascade = (css) => { const out = new Map(); for (const b of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/:root\s*\{([^}]*)\}/g)) for (const m of b[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out.set(m[1], m[2].trim()); return out; };
  const css = async (as) => { const r = await call('/assets/finui.css', { as, raw: true }); return { text: await r.res.text(), etag: r.headers.get('etag'), cache: r.headers.get('cache-control') }; };
  const set = (as, finui_preset) => call('/api/me/appearance', { as, method: 'PUT', body: { finui_preset } });
  const plain = await css(null);
  try {
    // A font choice (text Lora, headings Playfair Display, numbers Fira Code) brings its faces and its files with it.
    const type = { font: 'lora', heading: 'playfair-display', mono: 'fira-code' };
    const fontCode = presets.axes.map((a) => (type[a.key] ? a.options.findIndex((o) => o.key === type[a.key]) : 0).toString(36)).join('');
    for (const code of ['0101', '4321302101', fontCode]) {
      const r = await set('admin', code);
      eq(r.status, 200, `saving ${code}`);
      eq(r.json.finui_preset, code, 'the answer is the look now');
      eq((await ok('/api/me/appearance')).finui_preset, code, 'it reads back');
      const mine = await css('admin');
      assert(mine.etag && mine.etag !== plain.etag, `${code}: an ETag of its own`);
      assert(/private/.test(mine.cache || ''), `${code}: one person’s stylesheet is marked private: ${mine.cache}`);
      assert(mine.text.startsWith(plain.text), `${code}: FinUI's stylesheet first, as it ships`);
      const block = mine.text.slice(plain.text.length);
      assert(block.includes(`FinUI preset ${code}`), `${code}: the preset is named`);
      eq([...cascade(block)].sort(), [...tokens(presets, decode(presets, code))].sort(), `${code}: finstats' tokens and FinUI's`);
      for (const f of block.matchAll(/url\("fonts\/([^"]+)"\)/g)) {
        const r = await fetch(`${BASE}/assets/fonts/${f[1]}`);
        eq(r.status, 200, `${code}: its font ${f[1]} is served beside finui.css`);
        assert(/font\/woff2/.test(r.headers.get('content-type')), `${f[1]}: ${r.headers.get('content-type')}`);
      }
      if (code === fontCode) assert(['Lora Variable', 'Playfair Display Variable', 'Fira Code Variable'].every((f) => block.includes(`font-family: "${f}"`)), 'the three fonts’ faces');
    }
    eq((await css('user')).text, plain.text, 'somebody else still sees FinUI as it ships');
    eq((await css(null)).text, plain.text, 'and so does somebody signed out');
    eq((await set('user', '02')).status, 200, 'anyone signed in chooses their own');
    assert((await css('user')).text.includes('FinUI preset 02,'), 'the other person’s own look');
    assert((await css('admin')).text.includes(`FinUI preset ${fontCode},`), 'which changed nothing of the first person’s');
    const bad = await set('admin', 'zz');
    eq(bad.status, 400, 'a code that names no preset');
    assert(/preset/.test(bad.text), bad.text);
    assert((await css('admin')).text.includes(`FinUI preset ${fontCode},`), 'a refused code changed nothing');
    eq((await call('/api/me/appearance', { as: null, method: 'PUT', body: { finui_preset: '01' } })).status, 401, 'somebody signed out');
    assert(Number(sql(`select count(*) from audit where kind = 'appearance_changed' and user_id = '${ADMIN}'`)) >= 2, 'a change of look is in the audit log');
    eq((await ok('/api/settings')).finui_preset, undefined, 'there is no look for everyone any more');
  } finally {
    await set('admin', ''); await set('user', '');
  }
  eq((await css('admin')).text, plain.text, 'none: FinUI as it ships');
});

section('Library health');
{
  const w = (q) => execFileSync('sqlite3', [process.env.QA_DB, q], { encoding: 'utf8' });
  const setArtwork = (items) => fetch(`${JF}/qa/artwork`, { method: 'POST', body: JSON.stringify(items) });
  const ROUTES = ['/api/library/health', '/api/library/health/findings'];
  const look = async () => {
    w(`INSERT INTO settings(key, value) VALUES ('library_synced_at', strftime('%s','now') - 60) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
    eq((await call('/api/tasks/sync_changes/run', { method: 'POST' })).status, 202);
    const t = await waitForTask('sync_changes');
    eq(t.state, 'ok', `the look failed: ${t.error}`);
  };
  const grants = async (keys) => { const r = await call(`/api/permissions/users/${USER}`, { method: 'PUT', body: { permissions: keys } }); eq(r.status, 200, r.text); };
  const theirs = async () => { const u = (await ok('/api/permissions')).users.find((x) => x.id === USER); assert(u, 'the person is not in /api/permissions by the id finstats keeps, so what they held could not be put back'); return u.permissions || []; };
  const findings = async (q) => ok(`/api/library/health/findings?${q}`);
  // A season of four or more, numbered from one, whose second and third episodes this check takes the files of.
  const [hSeries, hSeason] = sql("select series_id, parent_index_number from items where type = 'Episode' and parent_index_number > 0 and size_bytes is not null group by 1, 2 having count(*) >= 4 and min(index_number) = 1 order by 1, 2 limit 1").split('|');
  const ep = (n) => sql(`select id from items where type = 'Episode' and series_id = '${hSeries}' and parent_index_number = ${hSeason} and index_number = ${n}`);
  const hLib = sql(`select library_id from items where id = '${hSeries}'`);
  const film = sql("select id from items where type = 'Movie' and name = 'Open Water Club'");
  const filmLib = sql(`select library_id from items where id = '${film}'`);
  const COPY = kept('f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0');
  const cleanUp = async () => {
    await setArtwork([]);
    w(`CREATE TABLE IF NOT EXISTS qa_keep_eps(id, path, size_bytes);
       UPDATE items SET path = (SELECT k.path FROM qa_keep_eps k WHERE k.id = items.id), size_bytes = (SELECT k.size_bytes FROM qa_keep_eps k WHERE k.id = items.id),
         index_number_end = NULL WHERE id IN (SELECT id FROM qa_keep_eps);
       DROP TABLE IF EXISTS qa_keep_eps; DELETE FROM items WHERE id = '${COPY}';
       DELETE FROM health_findings; DELETE FROM health_libraries; DELETE FROM health_dismissed;
       DELETE FROM settings WHERE key IN ('health_computed_at', 'library_synced_at', 'changes_checked_at');`);
  };

  await check('library health is for those who may see the server; setting a finding aside also takes managing', async () => {
    for (const r of ROUTES) {
      eq((await call(r, { as: null })).status, 401, r);
      eq((await call(r, { as: 'user' })).status, 403, `${r} without see_server`);
    }
    for (const r of ['/api/library/health/dismiss', '/api/library/health/undismiss']) {
      eq((await call(r, { as: null, method: 'POST', body: { key: 'gap:x:1' } })).status, 401, r);
      eq((await call(r, { as: 'user', method: 'POST', body: { key: 'gap:x:1' } })).status, 403, r);
    }
    const cal = await mint('qa health calendar', { as: 'user', permissions: ['calendar:read'] });
    eq(cal.status, 201, cal.text);
    try {
      for (const r of ROUTES) eq((await call(r, { as: null, headers: { Authorization: 'Bearer ' + cal.json.key }, origin: false })).status, 403, `a calendar key on ${r}`);
      eq((await call('/api/library/health/dismiss', { as: null, method: 'POST', body: { key: 'gap:x:1' }, headers: { Authorization: 'Bearer ' + cal.json.key } })).status, 403, 'a calendar key setting a finding aside');
    } finally { await call(`/api/keys/${cal.json.id}`, { as: 'user', method: 'DELETE' }); }
  });

  await check('nothing is worked out on a request, and a look for metadata changes waits for the first library read', async () => {
    const d = await ok('/api/library/health');
    hasKeys(d, ['computed_at', 'total', 'wasted_bytes', 'kinds']);
    eq([d.computed_at, d.total], [null, 0]);
    eq(d.kinds.map((k) => k.kind), ['gap', 'season_drift', 'episode_drift', 'copies', 'versions', 'thin', 'dub', 'unidentified']);
    await look();
    eq((await ok('/api/library/health')).computed_at, null, 'the look worked findings out before a library read brought where files end');
    w("DELETE FROM settings WHERE key IN ('library_synced_at', 'changes_checked_at')");
  });

  await check('a hole in a season is found by the next look, and a file of two episodes fills it', async () => {
    w(`DROP TABLE IF EXISTS qa_keep_eps; CREATE TABLE qa_keep_eps AS SELECT id, path, size_bytes FROM items WHERE id IN ('${ep(2)}', '${ep(3)}');
       UPDATE items SET path = NULL, size_bytes = NULL WHERE id IN ('${ep(2)}', '${ep(3)}');
       INSERT INTO settings(key, value) VALUES ('health_computed_at', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value;`);
    try {
      await look();
      const key = `gap:${hSeries}:${hSeason}`;
      const gaps = await findings(`kind=gap&library_id=${hLib}`);
      const g = gaps.items.find((x) => x.key === key);
      assert(g, `no hole found: ${JSON.stringify(gaps.items.map((x) => x.key))}`);
      hasKeys(g, ['key', 'kind', 'item_id', 'title', 'evidence', 'libraries', 'wasted_bytes', 'found_at', 'dismissed', 'image_item_id', 'jellyfin_link']);
      eq([g.item_id, g.evidence.missing], [hSeries, [[2, 3]]]);
      eq(g.title, sql(`select name from items where id = '${hSeries}'`));
      assert(g.libraries.some((l) => l.id === hLib && l.name), `libraries ${JSON.stringify(g.libraries)}`);
      const s = await ok('/api/library/health');
      assert(s.computed_at > 1, 'the look worked the findings out');
      eq(s.total, s.kinds.reduce((n, k) => n + k.count, 0), 'the total is the kinds');
      const second = sql(`select size_bytes from qa_keep_eps where id = '${ep(2)}'`);
      await setArtwork([{ Id: ep(2), ParentId: hLib, Type: 'Episode', Name: 'Two in one', SeriesId: hSeries, ParentIndexNumber: Number(hSeason), IndexNumber: 2, IndexNumberEnd: 3,
        RunTimeTicks: 30000000000, MediaSources: [{ Path: '/media/qa/two-in-one.mkv', Size: Number(second), MediaStreams: [{ Type: 'Video', Codec: 'hevc', Width: 1920, Height: 1080 }] }] }]);
      w(`UPDATE items SET path = NULL, size_bytes = NULL WHERE id = '${ep(3)}'`);
      await look();
      eq(sql(`select index_number_end from items where id = '${ep(2)}'`), '3', 'where the file ends is kept');
      assert(!(await findings('kind=gap')).items.some((x) => x.key === key), 'S01E02-E03 is no hole');
    } finally { await cleanUp(); }
  });

  await check('the same film twice is a copy with the space it takes, and setting it aside takes managing and seeing the server', async () => {
    const [w0, h0, size, tmdb] = sql(`select width, height, size_bytes, json_extract(provider_ids, '$.Tmdb') from items where id = '${film}'`).split('|');
    const before = await theirs();
    try {
      w("INSERT INTO settings(key, value) VALUES ('health_computed_at', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
      await setArtwork([{ Id: COPY, ParentId: filmLib, Type: 'Movie', Name: 'Open Water Club', ProviderIds: { Tmdb: tmdb }, RunTimeTicks: 60000000000,
        MediaSources: [{ Path: '/media/qa/open-water-club.mkv', Size: Number(size) - 1000, MediaStreams: [{ Type: 'Video', Codec: 'h264', Width: Number(w0), Height: Number(h0) }] }] }]);
      await look();
      const key = `copies:${[film, COPY].sort()[0]}`;
      const c = (await findings('kind=copies&sort=wasted')).items.find((x) => x.key === key);
      assert(c, 'no copies found');
      eq([c.wasted_bytes, c.evidence.files.length], [Number(size) - 1000, 2]);
      // The finding is about the copy whose id sorts first, named as finstats keeps it; the link names it as Jellyfin does.
      eq(c.item_id, [film, COPY].sort()[0], 'the title the finding is about, by the id finstats keeps');
      eq(c.jellyfin_link, `${JF}/web/#/details?id=${bare([film, COPY].sort()[0])}`, 'opens where finstats reaches Jellyfin, by the id Jellyfin knows');
      eq(c.evidence.files.map((f) => f.id).sort(), [film, COPY].sort(), 'the two files, each by the id finstats keeps');
      eq((await ok('/api/library/health')).wasted_bytes >= c.wasted_bytes, true);
      eq((await call('/api/library/health/findings?sort=f.key;DROP TABLE items')).status, 200, 'an unknown sort is the default order');
      // Nothing in an answer says who watched what.
      const text = JSON.stringify(await findings('')) + JSON.stringify(await ok('/api/library/health'));
      for (const name of sql("select group_concat(name, '|') from users").split('|').filter((n) => n.length > 2)) assert(!text.includes(`"${name}"`), `${name} is named`);

      await grants(['see_server']);
      eq((await call('/api/library/health', { as: 'user' })).status, 200, 'see_server reads');
      eq((await call('/api/library/health/dismiss', { as: 'user', method: 'POST', body: { key } })).status, 403, 'reading is not setting aside');
      await grants(['manage']);
      eq((await call('/api/library/health/dismiss', { as: 'user', method: 'POST', body: { key } })).status, 403, 'managing a finding one cannot see');
      await grants(['manage', 'see_server']);
      eq((await call('/api/library/health/dismiss', { as: 'user', method: 'POST', body: { key, note: 'x'.repeat(501) } })).status, 400, 'a note is a line');
      eq((await call('/api/library/health/dismiss', { as: 'user', method: 'POST', body: { key: 'copies:nothing' } })).status, 404);
      const r = await call('/api/library/health/dismiss', { as: 'user', method: 'POST', body: { key, note: 'the 4K one is coming' } });
      eq(r.status, 200, r.text);
      assert(!(await findings('kind=copies')).items.some((x) => x.key === key), 'still listed after setting it aside');
      const aside = (await findings('dismissed=1')).items.find((x) => x.key === key);
      eq([aside && aside.note, aside && aside.dismissed_by, aside && aside.dismissed], ['the 4K one is coming', 'sam', true]);
      eq(sql(`select count(*) from audit where kind = 'finding_dismissed' and target = '${key}'`), '1', 'the audit log says who set it aside');
      await look();
      assert((await findings('dismissed=1')).items.some((x) => x.key === key), 'a rescan brought it back');
      w(`UPDATE items SET size_bytes = size_bytes + 1 WHERE id = '${film}'`);
      eq((await call('/api/tasks/sync_changes/run', { method: 'POST' })).status, 202); await waitForTask('sync_changes');
      assert((await findings('kind=copies')).items.some((x) => x.key === key && !x.dismissed), 'a replaced file is looked at again');
      w(`UPDATE items SET size_bytes = size_bytes - 1 WHERE id = '${film}'`);
      eq((await call('/api/library/health/undismiss', { as: 'user', method: 'POST', body: { key } })).status, 200);
      eq((await call('/api/library/health/undismiss', { as: 'user', method: 'POST', body: { key } })).status, 404, 'undismissed twice');
      eq(sql(`select count(*) from audit where kind = 'finding_undismissed' and target = '${key}'`), '1');
      assert((await findings('kind=copies')).items.some((x) => x.key === key), 'back on the list');
    } finally {
      await grants(before);
      await cleanUp();
    }
  });
}

section('API keys, the calendar feed and the audit log');
const HOUSEHOLD = sql(`select group_concat(name, '|') from users where id <> '${USER}'`).split('|').filter(Boolean);
// Everybody but the one the checks below are about: were the id not one finstats keeps, this would be everybody, and every
// "nobody else is named" below would refuse the person their own name.
if (sql(`select name from users where id = '${USER}'`) !== 'sam' || HOUSEHOLD.includes('sam') || HOUSEHOLD.length < 4) throw new Error(`the household is not everybody but sam: ${HOUSEHOLD.join(', ')}`);
const keyGrant = async (keys) => { const r = await call(`/api/permissions/users/${USER}`, { method: 'PUT', body: { permissions: keys } }); eq(r.status, 200, r.text); };
const bearer = (key) => ({ as: null, headers: { Authorization: 'Bearer ' + key }, origin: false });
let adminKey = null, userKey = null, calKey = null;
await check('a key is minted once, shown once, listed without its token, and answers like the cookie', async () => {
  const made = await mint('qa laptop');
  eq(made.status, 201, made.text);
  adminKey = made.json.key;
  assert(/^fs_[0-9a-f]{64}$/.test(adminKey), `the shape of a key: ${adminKey}`);
  const list = await ok('/api/keys');
  const mine = list.keys.find((k) => k.id === made.json.id);
  assert(mine && mine.mine && mine.people === 'everyone' && mine.permissions.includes('settings:edit') && mine.name === 'qa laptop', JSON.stringify(list));
  assert(!JSON.stringify(list).includes(adminKey), 'the token is never listed');
  // `manage` is told on the routes of the permission that takes it, and /auth/me is none of them.
  const strip = (o) => { const c = JSON.parse(JSON.stringify(o)); delete c.fetched_at; delete c.active_sessions; delete c.collector; if (c.user && c.user.permissions) delete c.user.permissions.manage; return c; };
  for (const p of ['/api/auth/me', '/api/stats/overview?days=30', '/api/users', '/api/settings']) {
    const viaKey = await call(p, bearer(adminKey)), viaCookie = await call(p);
    eq(viaKey.status, 200, `${p} with a key: ${viaKey.text.slice(0, 120)}`);
    eq(JSON.stringify(strip(viaKey.json)), JSON.stringify(strip(viaCookie.json)), `${p} answers the same either way`);
  }
  const u = await mint('qa phone', { as: 'user' });
  eq(u.status, 201); userKey = u.json.key;
  eq((await call('/api/settings', bearer(userKey))).status, 403, 'the viewer’s key gets the viewer’s refusals');
  eq((await call('/api/auth/me', bearer(userKey))).json.user.name, 'sam');
});
await check('a bearer header is judged strictly, and beats the cookie', async () => {
  const cases = [['Basic ' + adminKey, 401], [adminKey, 401], ['Bearer  ' + adminKey + '  ', 200], ['Bearer ' + adminKey.slice(0, -1), 401], ['Bearer ' + adminKey.toUpperCase(), 401], ['Bearer fs_' + 'z'.repeat(64), 401], ['Bearer', 401]];
  for (const [value, want] of cases) eq((await call('/api/summary', { as: null, headers: { Authorization: value }, origin: false })).status, want, `Authorization: ${value.slice(0, 20)}…`);
  // Admin cookie and the viewer's key together: the key wins, an invalid key never falls back to the cookie.
  eq((await call('/api/auth/me', { as: 'admin', headers: { Authorization: 'Bearer ' + userKey } })).json.user.name, 'sam');
  eq((await call('/api/auth/me', { as: 'admin', headers: { Authorization: 'Bearer fs_' + '0'.repeat(64) } })).status, 401);
});
await check('a key cannot mint or revoke keys, an expired one is refused, and a revoked one stops at once', async () => {
  eq((await call('/api/keys', { ...bearer(adminKey), method: 'POST', body: { name: 'x', permissions: ['recap:read'], people: 'me' } })).status, 403);
  const id = (await ok('/api/keys')).keys.find((k) => k.name === 'qa laptop').id;
  eq((await call(`/api/keys/${id}`, { ...bearer(adminKey), method: 'DELETE' })).status, 403);
  execFileSync('sqlite3', [process.env.QA_DB, `UPDATE api_keys SET expires_at = 1000 WHERE id = ${id}`]);
  eq((await call('/api/summary', bearer(adminKey))).status, 401, 'expired');
  execFileSync('sqlite3', [process.env.QA_DB, `UPDATE api_keys SET expires_at = NULL WHERE id = ${id}`]);
  eq((await call('/api/summary', bearer(adminKey))).status, 200);
  // The administrator sees the viewer's key with its owner, and revokes it.
  const theirs = (await ok('/api/keys')).keys.find((k) => k.name === 'qa phone');
  assert(theirs && theirs.user_name === 'sam' && !theirs.mine, JSON.stringify(theirs));
  eq((await call(`/api/keys/${theirs.id}`, { method: 'DELETE' })).status, 200);
  eq((await call('/api/summary', bearer(userKey))).status, 401, 'revoked');
  assert(!(await call('/api/keys', { as: 'user' })).json.keys.some((k) => k.id === theirs.id), 'gone from the list');
  eq((await call(`/api/keys/${theirs.id}`, { method: 'DELETE' })).status, 404, 'revoked twice is not there');
});
await check('a key dies with its maker’s access', async () => {
  const u = await mint('qa access', { as: 'user' });
  const key = u.json.key;
  eq((await call('/api/summary', bearer(key))).status, 200);
  const before = await ok('/api/permissions');
  await ok('/api/permissions/defaults', { method: 'PUT', body: { permissions: (before.defaults || []).filter((p) => p !== 'sign_in') } });
  await keyGrant([]);
  try { eq((await call('/api/summary', bearer(key))).status, 401, 'sign-in switched off, no grant: the key is dead'); }
  finally {
    await ok('/api/permissions/defaults', { method: 'PUT', body: { permissions: before.defaults || [] } });
    await keyGrant(['sign_in']);
  }
  eq((await call('/api/summary', bearer(key))).status, 200, 'and alive again with the access');
  await call(`/api/keys/${u.json.id}`, { as: 'user', method: 'DELETE' });
});
await check('the calendar feed needs a key in its address, opens with a calendar key alone, and names nobody', async () => {
  eq((await call('/api/calendar.ics', { as: null })).status, 401);
  eq((await call('/api/calendar.ics', { as: 'admin' })).status, 401, 'a cookie does not open a feed');
  const cal = await mint('qa calendar', { as: 'user', permissions: ['calendar:read'] });
  eq(cal.status, 201); calKey = cal.json.key;
  eq((await call('/api/summary', bearer(calKey))).status, 403, 'a calendar key opens nothing else');
  await ok('/api/tasks/sync_upcoming/run', { method: 'POST', body: {} }).catch(() => {});
  await waitForTask('sync_upcoming');
  const r = await call(`/api/calendar.ics?key=${calKey}&days=90`, { as: null });
  eq(r.status, 200, r.text.slice(0, 200));
  assert(/^text\/calendar/.test(r.headers.get('content-type')), r.headers.get('content-type'));
  const text = r.text;
  assert(text.startsWith('BEGIN:VCALENDAR\r\n') && text.endsWith('END:VCALENDAR\r\n'), 'a calendar');
  assert(text.includes('BEGIN:VEVENT'), 'with events from the pretend Sonarr and Radarr');
  assert(/\r\nSUMMARY:/.test(text) && /DTSTART;VALUE=DATE:\d{8}\r\n/.test(text), 'films are all-day events');
  assert(/DTSTART:\d{8}T\d{6}Z\r\nDURATION:PT1H/.test(text), 'episodes are timed events of an hour');
  for (const line of text.split('\r\n')) assert(Buffer.byteLength(line) <= 75, `a line over 75 octets: ${line.slice(0, 40)}`);
  assert(!/[^\r]\n/.test(text), 'CRLF throughout');
  for (const n of HOUSEHOLD) assert(!text.includes(n), `${n} is in the feed`);
  // An address is kept by whatever syncs the calendar and by every log on the way, so only a calendar key may be in one;
  // a full key opens the feed from the header, like everything else it opens.
  eq((await call(`/api/calendar.ics?key=${adminKey}`, { as: null })).status, 403, 'a full key in the address');
  const full = await call('/api/calendar.ics', bearer(adminKey));
  eq(full.status, 200, 'a full key opens it from the header');
  for (const n of HOUSEHOLD.concat(['alex'])) assert(!full.text.includes(n), `${n} is in the administrator’s feed: names never travel`);
  eq((await call(`/api/calendar.ics?key=${calKey}&mine=1`, { as: null })).status, 200);
});
// 2.5.0: a key says what it may do, whose data it reads, from where and from when to when.
const keyBody = (over = {}) => ({ name: 'qa contract', permissions: ['activity:read'], people: 'me', ...over });
const inOrder = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, inOrder(o[k])])) : o);
const same = (a, b, msg) => eq(inOrder(a), inOrder(b), msg);
const dropKey = (id, opts = {}) => call(`/api/keys/${id}`, { method: 'DELETE', ...opts });
await check('a key is answered whole: what it may do, whose data, from where, when, and what its maker lost', async () => {
  const now = Math.floor(Date.now() / 1000);
  await keyGrant(['sign_in', 'see_everyone', 'see_server']);
  const made = await call('/api/keys', { as: 'user', method: 'POST', body: keyBody({ permissions: ['server:read', 'watchlist:edit', 'watchlist:read'], people: 'everyone', ip_allow: ['127.0.0.5/24', '192.168.1.10'], ip_deny: ['10.0.0.0/8'], starts_at: now - 5, expires_at: now + 900 }) });
  try {
    eq(made.status, 201, made.text);
    const { key, ...rest } = made.json;
    assert(/^fs_[0-9a-f]{64}$/.test(key));
    same(rest, { id: rest.id, name: 'qa contract', permissions: ['watchlist:edit', 'server:read'], people: 'everyone', ip_allow: ['127.0.0.0/24', '192.168.1.10'], ip_deny: ['10.0.0.0/8'],
      created_at: rest.created_at, updated_at: null, rolled_at: null, starts_at: now - 5, expires_at: now + 900, last_used_at: null, last_used_ip: null, user_id: USER, user_name: 'sam',
      has_image: rest.has_image, mine: true, lost: [] }, 'the new key');
    const list = await ok('/api/keys', { as: 'user' });
    eq(list.max, 20);
    same(list.keys.find((k) => k.id === rest.id), rest, 'the list tells of it the same way');
    const me = await ok('/api/keys/verify', bearer(key));
    same(me, { id: rest.id, name: 'qa contract', permissions: ['watchlist:edit', 'server:read'], people: 'everyone', starts_at: now - 5, expires_at: now + 900, user: { id: USER, name: 'sam' } });
    await keyGrant(['sign_in']);
    const after = (await ok('/api/keys', { as: 'user' })).keys.find((k) => k.id === rest.id);
    eq([after.permissions, after.lost], [rest.permissions, ['server:read', 'everyone']], 'what sam no longer holds');
    const works = await ok('/api/keys/verify', bearer(key));
    eq([works.permissions, works.people], [['watchlist:edit'], 'me'], 'what works now');
    eq((await call('/api/server', bearer(key))).status, 403);
  } finally { await keyGrant(['sign_in']); await dropKey(made.json.id, { as: 'user' }); }
  eq((await call('/api/keys/verify')).status, 400, 'a browser has no key to be told about');
});
await check('a form for a key is refused with the field it is about', async () => {
  const now = Math.floor(Date.now() / 1000), far = now + 3651 * 86400;
  const cases = [['name', { name: '' }], ['name', { name: 'x'.repeat(61) }], ['permissions', { permissions: [] }], ['permissions', { permissions: ['activity:write'] }], ['permissions', { permissions: ['audit:read'] }],
    ['people', { people: undefined }], ['people', { people: 'all' }], ['ip_allow', { ip_allow: ['nas'] }], ['ip_allow', { ip_allow: ['10.0.0.0/33'] }], ['ip_deny', { ip_deny: Array.from({ length: 21 }, (_, i) => `10.0.0.${i}`) }],
    ['starts_at', { starts_at: far }], ['expires_at', { expires_at: now - 1 }], ['expires_at', { starts_at: now + 100, expires_at: now + 50 }], ['expires_at', { expires_at: far }]];
  const k = (await call('/api/keys', { method: 'POST', body: keyBody() })).json;
  try {
    for (const [field, over] of cases) for (const [path, method] of [['/api/keys', 'POST'], [`/api/keys/${k.id}`, 'PUT']]) {
      const r = await call(path, { method, body: keyBody(over) });
      eq([r.status, r.json && r.json.field, typeof (r.json && r.json.error)], [400, field, 'string'], `${method} ${JSON.stringify(over).slice(0, 60)}: ${r.text}`);
    }
    // And what its maker does not hold, or may not see.
    for (const [field, over] of [['permissions', { permissions: ['recap:read', 'settings:read'] }], ['people', { people: 'everyone' }]]) {
      const r = await call('/api/keys', { as: 'user', method: 'POST', body: keyBody(over) });
      eq([r.status, r.json.field], [400, field], r.text);
    }
  } finally { await dropKey(k.id); }
});
await check('a key used from an address it does not name is refused, written down once, and not a use of it', async () => {
  const k = (await call('/api/keys', { method: 'POST', body: keyBody({ ip_allow: ['127.0.0.0/25'], ip_deny: ['127.0.0.7'] }) })).json;
  const h = { headers: { Authorization: 'Bearer ' + k.key }, method: 'GET', origin: false };
  const at = async (ip) => (await from(ip, '/api/activity', h)).status;
  const row = () => sql(`select coalesce(last_used_at, 0) from api_keys where id = ${k.id}`), refusals = () => sql(`select count(*) from audit where kind = 'key_refused' and key_id = ${k.id}`);
  try {
    eq([await at('127.0.2.9'), await at('127.0.2.9'), await at('127.0.0.7')], [403, 403, 403], 'from outside, and from the one refused by name');
    eq([row(), refusals()], ['0', '1'], 'no use of it, and one entry');
    eq(await at('127.0.0.8'), 200);
    assert(row() !== '0', 'a use from where it may be used is written down');
    // Through a proxy nobody named, the address is the proxy's: nobody's to judge.
    eq((await from('127.0.0.8', '/api/activity', { ...h, headers: { ...h.headers, 'X-Forwarded-For': '127.0.0.8' } })).status, 403, 'behind a proxy FinStats does not believe');
    eq((await call(`/api/keys/${k.id}`, { method: 'PUT', body: keyBody() })).status, 200);
    eq(await at('127.0.2.9'), 200, 'no list, from anywhere, at the next request');
  } finally { await dropKey(k.id); }
});
await check('a key opens nothing before it starts, nor after it ends', async () => {
  const now = Math.floor(Date.now() / 1000);
  const k = (await call('/api/keys', { method: 'POST', body: keyBody({ starts_at: now + 600 }) })).json;
  try {
    eq((await call('/api/activity', bearer(k.key))).status, 401, 'not begun');
    eq((await call(`/api/keys/${k.id}`, { method: 'PUT', body: keyBody({ expires_at: now + 600 }) })).status, 200);
    eq((await call('/api/activity', bearer(k.key))).status, 200);
    execFileSync('sqlite3', [process.env.QA_DB, `UPDATE api_keys SET expires_at = ${now - 1} WHERE id = ${k.id}`]);
    eq((await call('/api/activity', bearer(k.key))).status, 401, 'over');
  } finally { await dropKey(k.id); }
});
await check('a key changed is another key at the next request, rolled its old secret stops, and only its maker does either', async () => {
  const k = (await call('/api/keys', { as: 'user', method: 'POST', body: keyBody() })).json;
  const audit = (kind) => sql(`select detail from audit where kind = '${kind}' and target = '${k.id}'`);
  try {
    eq([(await call('/api/activity', bearer(k.key))).status, (await call('/api/recap', bearer(k.key))).status], [200, 403]);
    const body = keyBody({ permissions: ['recap:read'], name: 'qa changed' });
    eq((await call(`/api/keys/${k.id}`, { method: 'PUT', body })).status, 403, 'an administrator revokes somebody’s key, and does not edit it');
    eq((await call(`/api/keys/${k.id}/roll`, { method: 'POST' })).status, 403);
    const changed = await call(`/api/keys/${k.id}`, { as: 'user', method: 'PUT', body });
    eq([changed.status, changed.json.permissions, changed.json.name, 'key' in changed.json], [200, ['recap:read'], 'qa changed', false], changed.text);
    assert(changed.json.updated_at, 'no time of the change');
    eq([(await call('/api/activity', bearer(k.key))).status, (await call('/api/recap', bearer(k.key))).status], [403, 200], 'what it may do now');
    eq(JSON.parse(audit('key_changed')).changed.map((c) => c.key), ['name', 'permissions']);
    const rolled = await call(`/api/keys/${k.id}/roll`, { as: 'user', method: 'POST' });
    eq([rolled.status, rolled.json.id, rolled.json.name], [200, k.id, 'qa changed'], rolled.text);
    assert(/^fs_[0-9a-f]{64}$/.test(rolled.json.key) && rolled.json.key !== k.key && rolled.json.rolled_at);
    eq([(await call('/api/recap', bearer(k.key))).status, (await call('/api/recap', bearer(rolled.json.key))).status], [401, 200], 'the old secret and the new');
    assert(audit('key_rolled').includes('qa changed') && !audit('key_rolled').includes('fs_'));
    // A calendar's key stands in an address: it is never made into more.
    const cal = (await mint('qa cal', { as: 'user', permissions: ['calendar:read'] })).json;
    const more = await call(`/api/keys/${cal.id}`, { as: 'user', method: 'PUT', body: keyBody({ permissions: ['calendar:read', 'recap:read'] }) });
    eq([more.status, more.json.field], [400, 'permissions'], more.text);
    await dropKey(cal.id, { as: 'user' });
  } finally { await dropKey(k.id, { as: 'user' }); }
});
await check('the docs say of every endpoint what it takes from a key, as the API describes itself', async () => {
  const page = readFileSync(path.join(BESIDE, 'docs/docs/finstats/api.md'), 'utf8');
  // The section's own table, to the next heading of the page: a later section's table of two columns (what an address
  // answers while the database is updated) is not about keys, and was read as if it were.
  const from = page.indexOf('### What each endpoint takes'), to = page.indexOf('\n## ', from);
  assert(from > 0 && to > from, 'the page has no "What each endpoint takes", or it is the last section now');
  const said = Object.fromEntries([...page.slice(from, to).matchAll(/^\| `([A-Z]+) \/api(\S+)` \| (.+) \|$/gm)].map((m) => [`${m[1]} ${m[2]}`, m[3]]));
  const api = await ok('/api/openapi.json');
  eq(api.openapi, '3.1.0');
  const is = {};
  for (const [path, ops] of Object.entries(api.paths)) for (const [method, op] of Object.entries(ops)) {
    const needs = [op['x-finstats-permission']].flat().filter(Boolean);
    is[`${method.toUpperCase()} ${path}`] = !op.security ? 'no credential' : needs.length ? needs.map((n) => `\`${n}\``).join(' or ') : op.security.some((s) => 'key' in s) ? 'any key' : '**a signed-in browser**';
  }
  const wrong = [...new Set([...Object.keys(is), ...Object.keys(said)])].filter((k) => is[k] !== said[k]);
  assert(!wrong.length, wrong.map((k) => `${k}: the docs say ${said[k]}, the API ${is[k]}`).join('\n'));
  return `${Object.keys(is).length} endpoints`;
});
await check('a template of one’s own is kept by name, listed to its owner alone, replaced by its name and removed; a key can do none of it', async () => {
  const keep = (body, opts = {}) => call('/api/keys/templates', { method: 'POST', body, ...opts });
  const saved = async (as) => (await ok('/api/keys/permissions', { as })).saved;
  const before = await saved('admin');
  const made = await keep({ name: 'QA dashboards', permissions: ['statistics:read', 'now_playing:read'], people: 'everyone' });
  eq(made.status, 201, made.text);
  hasKeys(made.json, ['id', 'name', 'permissions', 'people', 'created_at']);
  // In the selector's order, whatever order they were sent in.
  eq([made.json.permissions, made.json.people], [['now_playing:read', 'statistics:read'], 'everyone']);
  eq((await saved('admin')).map((t) => t.name).includes('QA dashboards'), true, 'listed to its owner');
  eq((await saved('user')).some((t) => t.name === 'QA dashboards'), false, 'and to nobody else');
  eq((await ok('/api/keys/permissions')).saved_max, 20);
  // The same name again is the same template, with what it holds now.
  const again = await keep({ name: 'QA dashboards', permissions: ['recap:read'], people: 'me' });
  eq([again.status, again.json.id, again.json.permissions, again.json.people], [201, made.json.id, ['recap:read'], 'me']);
  eq((await saved('admin')).length, before.length + 1, 'replaced, not doubled');
  // What a form may not be, said at its field.
  for (const [body, field] of [[{ name: ' ', permissions: ['recap:read'], people: 'me' }, 'name'], [{ name: 'x', permissions: [], people: 'me' }, 'permissions'],
    [{ name: 'x', permissions: ['time_travel:edit'], people: 'me' }, 'permissions'], [{ name: 'x', permissions: ['recap:read'] }, 'people']]) {
    const r = await keep(body); eq([r.status, r.json.field], [400, field], JSON.stringify(body));
  }
  // Somebody who may not give a permission may still keep a template that names it: it opens nothing, and the key made from it is refused.
  const theirs = await keep({ name: 'QA theirs', permissions: ['backups:edit'], people: 'everyone' }, { as: 'user' });
  eq(theirs.status, 201, theirs.text);
  eq((await mint('qa from theirs', { as: 'user', permissions: theirs.json.permissions, people: 'me' })).status, 400, 'a key of what they do not hold');
  // Somebody else's template is not there to remove.
  eq((await call(`/api/keys/templates/${made.json.id}`, { method: 'DELETE', as: 'user' })).status, 404);
  // A key, whatever it holds, neither keeps nor removes one.
  const k = await mint('qa templates', {});
  const withKey = { as: null, origin: false, headers: { Authorization: `Bearer ${k.json.key}` } };
  eq([(await keep({ name: 'QA by key', permissions: ['recap:read'], people: 'me' }, withKey)).status, (await call(`/api/keys/templates/${made.json.id}`, { method: 'DELETE', ...withKey })).status], [403, 403]);
  await dropKey(k.json.id);
  eq((await call(`/api/keys/templates/${made.json.id}`, { method: 'DELETE' })).status, 200);
  eq((await call(`/api/keys/templates/${made.json.id}`, { method: 'DELETE' })).status, 404, 'gone is gone');
  eq((await call(`/api/keys/templates/${theirs.json.id}`, { method: 'DELETE', as: 'user' })).status, 200);
  eq((await saved('admin')).length, before.length);
});
await check('the selector is in words, and offers each person what they may give', async () => {
  const of = async (as) => { const c = await ok('/api/keys/permissions', { as }); return { c, grantable: c.groups.flatMap((g) => g.levels).filter((l) => l.grantable).map((l) => l.permission) }; };
  const admin = await of('admin'), sam = await of('user');
  eq(admin.grantable.length, admin.c.groups.flatMap((g) => g.levels).length, 'an administrator may give everything');
  eq([admin.c.may_everyone, sam.c.may_everyone], [true, false]);
  assert(sam.grantable.includes('activity:read') && !sam.grantable.some((p) => /^(settings|audit|backups|server|security|addresses|imports):/.test(p)), sam.grantable.join(' '));
  for (const c of [admin.c, sam.c]) {
    hasKeys(c, ['areas', 'groups', 'templates', 'may_everyone']);
    for (const g of c.groups) { assert(c.areas.some((a) => a.key === g.area), g.area); for (const l of g.levels) assert(l.what && !l.what.includes('server.'), l.what); }
    for (const t of c.templates) assert(t.permissions.length && t.label && t.what, JSON.stringify(t));
  }
  const nb = await ok('/api/keys/permissions', { headers: { 'X-FinStats-Language': 'nb-NO' } });
  assert(nb.groups[0].label !== admin.c.groups[0].label, `in English to a Norwegian reader: ${nb.groups[0].label}`);
  // Each template is a key somebody can make as it stands.
  for (const t of sam.c.templates) {
    const r = await mint(`qa ${t.key}`, { as: 'user', permissions: t.permissions, people: t.people });
    eq(r.status, 201, `${t.key}: ${r.text}`); await dropKey(r.json.id, { as: 'user' });
  }
});

// 2.3.0: Export .ics on Pipeline → Upcoming. A route of its own behind the session, never the feed: the same builder, the
// same narrowing Upcoming gets, and a file to import once rather than a calendar that keeps itself current.
const unstamped = (t) => t.replace(/\r\nDTSTAMP:[^\r]*/g, '');
// sam "follows" a show by having played it within FOLLOW_DAYS (120). The seed's dates are fixed, so its plays age out of
// that window as the calendar moves on: one play of a show on the calendar, a week ago, keeps what follows provable.
const followed = sql("select i.id || '|' || i.series_id from items i join item_external x on x.item_id = i.series_id and x.source = 'Tvdb' where i.type = 'Episode' and i.removed = 0 and x.value in (select cast(tvdb_id as text) from upcoming where kind = 'episode') limit 1").split('|');
const weekAgo = Math.floor(Date.now() / 1000) - 7 * 86400;
execFileSync('sqlite3', [process.env.QA_DB, `INSERT INTO playbacks(source, source_id, user_id, user_name, item_id, item_name, item_type, series_id, started_at, ended_at, duration_s)
  VALUES ('qa', 'qa-follows-1', '${process.env.USER_ID}', 'sam', '${followed[0]}', 'Pilot', 'Episode', '${followed[1]}', ${weekAgo}, ${weekAgo + 1800}, 1800)`]);
await check('Export .ics downloads what Upcoming shows: the session opens it, and its events are the feed’s for the same person and filters', async () => {
  const seen0 = (await (await fetch(`${process.env.ARR_BASE}/__seen`)).json()).length;
  const asked0 = (await (await fetch(`${JF}/qa/requests?since=0`)).json()).total;
  const audit0 = sql('select count(*) from audit');
  const r = await call('/api/upcoming.ics?days=30', { as: 'user' });
  eq(r.status, 200, r.text.slice(0, 200));
  eq(r.headers.get('content-type'), 'text/calendar; charset=utf-8');
  eq(r.headers.get('content-disposition'), 'attachment; filename="finstats-upcoming.ics"');
  assert(r.text.startsWith('BEGIN:VCALENDAR\r\n') && r.text.endsWith('END:VCALENDAR\r\n') && r.text.includes('BEGIN:VEVENT'), 'a calendar with events');
  // calKey is sam's, and sam is the session here: one person, the same filters, the same events.
  eq(unstamped(r.text), unstamped((await call(`/api/calendar.ics?key=${calKey}&days=30`, { as: null })).text), 'the export and the feed differ');
  eq(unstamped((await call('/api/upcoming.ics?days=30&mine=true', { as: 'user' })).text), unstamped((await call(`/api/calendar.ics?key=${calKey}&days=30&mine=1`, { as: null })).text), 'only what they watch');
  eq(unstamped((await call('/api/upcoming.ics?days=900', { as: 'user' })).text), unstamped((await call('/api/upcoming.ics?days=90', { as: 'user' })).text), 'days clamped to 90 as the feed clamps them');
  for (const n of HOUSEHOLD.concat(['alex'])) assert(!r.text.includes(n), `${n} is in the export`);
  // Somebody else's agenda, exported by an administrator into their own calendar: what that person watches is not "You".
  assert(r.text.includes('You watch this'), 'sam follows nothing, so the next assertion proves nothing');
  const theirs = await call(`/api/upcoming.ics?days=30&user_id=${process.env.USER_ID}`, { as: 'admin' });
  eq(theirs.status, 200);
  assert(theirs.text.includes('BEGIN:VEVENT') && !theirs.text.includes('You watch this'), 'an administrator’s file of sam’s agenda says “You watch this”');
  assert(r.text.includes('\r\nX-WR-CALNAME:FinStats: coming up\r\n'), 'the calendar app shows a name that is not FinStats');
  // A read: no audit entry, and nothing asked of Jellyfin, Sonarr, Radarr or Seerr.
  eq(sql('select count(*) from audit'), audit0, 'the export was audited');
  // The queue and Seerr's probe have loops of their own that may come round meanwhile; anything else is the export asking.
  const asked = (await (await fetch(`${process.env.ARR_BASE}/__seen`)).json()).slice(seen0).filter((x) => !/\/queue$|\/request|^\/__/.test(x.path));
  eq(asked.map((x) => x.path), [], 'the export asked Sonarr, Radarr or Seerr');
  // The collector's own reads of the sessions and the jobs card's of the tasks come round on their own clocks meanwhile.
  const jf = (await (await fetch(`${JF}/qa/requests?since=${asked0}`)).json()).requests.filter((x) => !/^(GET )?\/(Sessions|ScheduledTasks|socket)/.test(String(x)));
  eq(jf, [], 'the export asked Jellyfin');
});
await check('Export .ics: no session, no file; a calendar key is refused there, and the feed still refuses the cookie', async () => {
  eq((await call('/api/upcoming.ics', { as: null })).status, 401);
  eq((await call('/api/upcoming.ics', bearer(calKey))).status, 403, 'a calendar key opens the feed and nothing else');
  eq((await call('/api/calendar.ics', { as: 'user' })).status, 401, 'a cookie does not open the feed');
  eq((await call('/api/upcoming.ics', bearer(adminKey))).status, 200, 'a full key is a script, and may');
});
await check('Export .ics for somebody else needs see everyone; without it, it is always one’s own', async () => {
  const mine = await call('/api/upcoming.ics?days=30&mine=true', { as: 'user' });
  eq(mine.status, 200);
  const own = unstamped(mine.text);
  for (const who of [ADMIN, bare(ADMIN)]) eq(unstamped((await call(`/api/upcoming.ics?days=30&mine=true&user_id=${who}`, { as: 'user' })).text), own, `a user_id widened it (${who})`);
  // …and it would have had somewhere to widen to: the administrator's own file is another one.
  assert(unstamped((await call('/api/upcoming.ics?days=30&mine=true')).text) !== own, 'the administrator follows exactly what sam does, so nothing here could tell them apart');
  // The administrator gets sam's events; only "You watch this" is left out, since the file goes into their calendar.
  const uids = (t) => t.split('\r\n').filter((l) => l.startsWith('UID:'));
  assert(uids(own).length, 'sam follows nothing, so this proves nothing');
  for (const who of [USER, bare(USER)]) eq(uids((await call(`/api/upcoming.ics?days=30&mine=true&user_id=${who}`)).text), uids(own), `the administrator asking for sam (${who}) gets sam’s`);
});
execFileSync('sqlite3', [process.env.QA_DB, "DELETE FROM playbacks WHERE source_id = 'qa-follows-1'"]);
await check('every kind the audit log records has its words on the page, not its id', async () => {
  // Eight kinds (a play or a backup brought back, the trash emptied, public profiles, the look) showed as their raw id
  // with an empty Detail cell.
  const rust = fs.readFileSync(path.join(ROOT, 'src/audit.rs'), 'utf8');
  const kinds = [...rust.slice(rust.indexOf('pub const KINDS'), rust.indexOf('];', rust.indexOf('pub const KINDS'))).matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
  assert(kinds.length > 30, `read ${kinds.length} kinds`);
  // The words are the catalogues' (2.3.0), one per kind in every language, and the page asks for them by kind.
  const page = fs.readFileSync(path.join(ROOT, 'ui/src/pages/audit.tsx'), 'utf8');
  assert(page.includes('pages.audit.kind.'), 'the audit page does not name a kind through the catalogue');
  // The page knows its kinds by a list of its own: one it lacks is shown by its id, whatever the catalogue says.
  const listed = page.slice(page.indexOf('const KINDS'), page.indexOf('];', page.indexOf('const KINDS')));
  eq(kinds.filter((k) => !listed.includes(`'${k}'`)), [], 'kinds the page does not list');
  for (const tag of ['en-GB', 'en-US', 'nb-NO', 'nn-NO']) {
    const words = JSON.parse(fs.readFileSync(path.join(ROOT, `web/assets/i18n/${tag}.json`), 'utf8')).pages.audit.kind || {};
    eq(kinds.filter((k) => typeof words[k] !== 'string' || !words[k].trim()), [], `${tag}: kinds without a label`);
  }
});
await check('the audit log says who changed what, and is the administrators’ alone', async () => {
  const before = (await ok('/api/settings')).min_play_s;
  await ok('/api/settings', { method: 'PUT', body: { min_play_s: before + 1 } });
  try {
    const log = await ok('/api/audit?kind=setting_changed');
    const row = log.rows[0];
    assert(row && row.kind === 'setting_changed' && row.user_name === 'alex', JSON.stringify(row));
    eq(row.detail.changed[0].key, 'min_play_s'); eq(row.detail.changed[0].to, before + 1);
    assert(row.ip, 'the address it came from');
    assert(log.kinds.includes('setting_changed') && log.kinds.includes('key_created'), `kinds: ${log.kinds}`);
    const revoked = (await ok('/api/audit?kind=key_revoked')).rows;
    assert(revoked.some((r) => r.detail.name === 'qa phone' && r.user_name === 'alex'), `the administrator’s revocation of the viewer’s key is on record: ${JSON.stringify(revoked.map((r) => r.detail))}`);
    const found = await ok('/api/audit?q=min_play_s');
    assert(found.total >= 1);
    eq((await ok('/api/audit?kind=nonsense')).total, 0, 'an unknown kind is an empty list');
    eq((await ok('/api/audit?sort=detail')).rows.length > 0, true, 'an unknown sort falls back');
  } finally { await ok('/api/settings', { method: 'PUT', body: { min_play_s: before } }); }
  const failed = await from('127.0.0.3', '/api/auth/login', { method: 'POST', body: { username: 'mallory', password: 'nope' } });
  eq(failed.status, 401);
  const sf = (await ok('/api/audit?kind=sign_in_failed')).rows[0];
  assert(sf && sf.user_name === 'mallory' && sf.outcome === 'failed' && sf.ip === '127.0.0.3', JSON.stringify(sf));
  eq((await call('/api/audit', { as: 'user' })).status, 403);
  await keyGrant(['sign_in', 'see_server']);
  try { eq((await call('/api/audit', { as: 'user' })).status, 403, 'see_server is not enough: administrators only'); }
  finally { await keyGrant(['sign_in']); }
});

section('Library access follows Jellyfin');
await check('somebody Jellyfin keeps to one library sees that library and its titles, and the rest is not there for them', async () => {
  const libs = (await ok('/api/libraries?days=0')).libraries;
  const films = libs.find((l) => l.collection_type === 'movies' && !l.removed);
  assert(films, 'a film library to keep sam to');
  const elsewhere = sql(`select id from items where removed = 0 and type = 'Movie' and library_id <> '${films.id}' limit 1`)
    || sql(`select id from items where removed = 0 and type = 'Series' and library_id <> '${films.id}' limit 1`);
  const inside = sql(`select id from items where removed = 0 and type = 'Movie' and library_id = '${films.id}' limit 1`);
  assert(elsewhere && inside, 'a title in the library and one outside it');
  const read = async () => { eq((await call('/api/tasks/sync_users/run', { method: 'POST' })).status, 202); await waitForTask('sync_users'); };
  await fetch(`${JF}/qa/policy?name=sam&folders=${films.id}`);
  await read();
  try {
    const seen = (await ok('/api/libraries?days=0', { as: 'user' })).libraries.map((l) => l.id);
    eq(seen, [films.id], 'the libraries sam is shown');
    eq((await call(`/api/items/${inside}?days=0`, { as: 'user' })).status, 200, 'a title in the library Jellyfin opens to them');
    // Hidden by the id finstats keeps and by the one an address from before 2.5.0 holds; and each of the three is there for
    // the administrator, so what is refused is the title and not the address.
    for (const id of [elsewhere, bare(elsewhere)]) {
      eq((await call(`/api/items/${id}?days=0`, { as: 'user' })).status, 404, `a title Jellyfin hides is not there, as an unknown one is not (${id})`);
      eq((await call(`/api/img/item/${id}?w=300`, { as: 'user' })).status, 404, `nor is its picture (${id})`);
      eq((await call(`/api/theme/item/${id}`, { as: 'user' })).status, 404, `nor its theme song (${id})`);
      eq((await call(`/api/items/${id}?days=0`)).status, 200, `the same title, asked by the administrator (${id})`);
      eq((await call(`/api/theme/item/${id}`, { raw: true })).status, 200, `its theme song, asked by the administrator (${id})`);
    }
    for (const id of [inside, bare(inside)]) eq((await ok(`/api/items/${id}?days=0`, { as: 'user' })).item.id, inside, `a title in their library, asked as ${id}`);
    const inLibrary = Number(sql(`select count(distinct p.person_id) from item_people p join items i on i.id = p.item_id and i.removed = 0 where i.library_id = '${films.id}'`));
    eq((await ok('/api/people', { as: 'user' })).total, inLibrary, 'everybody in /people is in a title Jellyfin opens to them');
    eq((await call(`/api/items/${elsewhere}?days=0`)).status, 200, 'an administrator sees everything');
    // Sonarr's poster and the watchlist's next episode of a show kept from them are not theirs either (fifth pass #10).
    const show = sql(`select i.id || '|' || x.value from items i join item_external x on x.item_id = i.id and x.source = 'Tvdb' where i.type = 'Series' and i.removed = 0 and i.library_id <> '${films.id}' limit 1`).split('|');
    const dated = sql(`select external_id || '|' || service_id || '|' || arr_media_id || '|' || release from upcoming where kind = 'episode' and arr_media_id is not null limit 1`).split('|');
    const row = `service_id = ${dated[1]} AND kind = 'episode' AND external_id = ${dated[0]} AND release = '${dated[3]}'`;
    if (show[1] && dated[2]) {
      const was = sql(`select coalesce(item_id, '') || '|' || coalesce(tvdb_id, '') from upcoming where ${row}`).split('|');
      execFileSync('sqlite3', [process.env.QA_DB, `UPDATE upcoming SET item_id = '${show[0]}', tvdb_id = ${show[1]} WHERE ${row}`]);
      let added;
      try {
        eq((await call(`/api/img/arr/${dated[1]}/${dated[2]}`, { as: 'user', raw: true })).status, 404, 'the Sonarr poster of a show Jellyfin hides');
        eq((await call(`/api/img/arr/${dated[1]}/${dated[2]}`, { raw: true })).status, 200, 'the same poster for an administrator');
        added = await call('/api/me/watchlist', { as: 'user', method: 'POST', body: { kind: 'Series', tvdb_id: show[1], title: 'x' } });
        eq(added.status, 201, added.text);
        const entry = (await ok('/api/me/watchlist', { as: 'user' })).entries.find((e) => e.id === added.json.id);
        assert(entry && entry.state === 'not_on_server' && !entry.next, `a hidden show on the list: ${JSON.stringify(entry)}`);
      } finally {
        if (added && added.json) await call(`/api/me/watchlist/${added.json.id}`, { as: 'user', method: 'DELETE' });
        execFileSync('sqlite3', [process.env.QA_DB, `UPDATE upcoming SET item_id = ${was[0] ? `'${was[0]}'` : 'NULL'}, tvdb_id = ${was[1] || 'NULL'} WHERE ${row}`]);
      }
    } else assert(false, 'no show outside the film library with a Tvdb id, or nothing on the calendar, to try it with');
  } finally {
    await fetch(`${JF}/qa/policy?name=sam&folders=all`);
    await read();
  }
  eq((await call(`/api/items/${elsewhere}?days=0`, { as: 'user' })).status, 200, 'opened again in Jellyfin, open again here');
});

section('Open in Jellyfin');
await check('a title links to its own page in Jellyfin, at the address people use once an administrator gives one', async () => {
  const link = async () => (await ok(`/api/items/${movie}?days=0`)).item.jellyfin_link;
  eq(await link(), `${JF}/web/#/details?id=${bare(movie)}`, 'an administrator: the address finstats connects to, until another is given, and the id Jellyfin knows the title by');
  eq((await ok(`/api/items/${movie}?days=0`, { as: 'user' })).item.jellyfin_link, null, 'the address inside the house is told to administrators only');
  await keyGrant(['sign_in', 'manage']);
  try { eq((await call('/api/settings', { as: 'user', method: 'PUT', body: { jellyfin_public_url: 'https://evil.example' } })).status, 403, 'a manager cannot send everyone elsewhere'); }
  finally { await keyGrant(['sign_in']); }
  eq((await call('/api/settings', { method: 'PUT', body: { jellyfin_public_url: 'jellyfin.example.com' } })).status, 400, 'an address without http(s)://');
  eq((await call('/api/settings', { method: 'PUT', body: { jellyfin_public_url: 'javascript:alert(1)' } })).status, 400);
  await ok('/api/settings', { method: 'PUT', body: { jellyfin_public_url: 'https://jellyfin.example.com/' } });
  try {
    eq(await link(), `https://jellyfin.example.com/web/#/details?id=${bare(movie)}`);
    eq((await ok(`/api/items/${movie}?days=0`, { as: 'user' })).item.jellyfin_link, `https://jellyfin.example.com/web/#/details?id=${bare(movie)}`, 'everyone gets the button once there is an address for people');
    eq((await ok(`/api/items/${series}?days=0`)).item.jellyfin_link, `https://jellyfin.example.com/web/#/details?id=${bare(series)}`, 'a show too');
  } finally { await ok('/api/settings', { method: 'PUT', body: { jellyfin_public_url: '' } }); }
  const gone = sql("select id from items where removed = 1 limit 1");
  if (gone) eq((await ok(`/api/items/${gone}?days=0`)).item.jellyfin_link, null, 'nothing to open for a title Jellyfin no longer has');
});

section('Recap 2026');
await check('the year carries the four new chapters, each present or null', async () => {
  const r = await ok('/api/recap?year=2025');
  for (const k of ['together', 'finished', 'requests', 'versus']) assert(k in r, `${k} is missing`);
  assert(Array.isArray(r.story) && r.story[0] === 'year', `the page is told which cards there are: ${JSON.stringify(r.story)}`);
  const v = await ok('/api/recap?year=2025', { as: 'user' });
  for (const k of ['together', 'finished', 'requests', 'versus']) assert(k in v, `${k} is missing for the viewer`);
});
await check('the whole server\'s year is for Jellyfin administrators, and names and ranks nobody', async () => {
  eq((await call('/api/recap?year=2025&scope=server', { as: 'user' })).status, 403, 'a viewer');
  await keyGrant(['sign_in', 'see_everyone', 'manage']);
  try { eq((await call('/api/recap?year=2025&scope=server', { as: 'user' })).status, 403, 'granted everything grantable: still not'); }
  finally { await keyGrant(['sign_in']); }
  const r = await call('/api/recap?year=2025&scope=server');
  eq(r.status, 200, r.text.slice(0, 200));
  eq(r.json.scope.kind, 'server');
  assert(!('rank' in r.json) && !('clients' in r.json), 'no ranking, no apps');
  const everyone = sql(`select group_concat(name, '|') from users`).split('|').filter(Boolean);
  for (const n of everyone) assert(!r.text.includes(`"${n}"`), `${n} is named in the server's year`);
  const mine = await ok('/api/recap?year=2025');
  assert(r.json.totals.plays > mine.totals.plays, 'everybody\'s plays, not the administrator\'s');
  eq((await call('/api/recap?year=2025&scope=nonsense')).status, 400, 'an unknown scope is refused, not guessed');
});

await check('the year carries what its full-screen story plays, and an actor\'s place among viewers only with see_everyone', async () => {
  const r = await ok('/api/recap?year=2025');
  const p = r.play;
  assert(p && typeof p === 'object', 'no play');
  for (const k of ['shows', 'movies', 'people', 'genres', 'wall', 'new_shows', 'past']) assert(Array.isArray(p[k]), `play.${k} is not a list`);
  assert(p.shows.length > 0 && p.shows[0].months.length === 12, 'a show with its twelve months');
  eq(p.shows[0].months.reduce((a, n) => a + n, 0), p.shows[0].plays, 'its months add up to its plays');
  assert(p.wall.length > 0 && p.wall.every((id) => /^1:[0-9a-f]{32}$/.test(id)), 'the wall is posters by id, each with its server');
  assert(p.era === null || (p.era.decade % 10 === 0 && ['early', 'mid', 'late'].includes(p.era.part)), `an era: ${JSON.stringify(p.era)}`);
  const v = await ok('/api/recap?year=2025', { as: 'user' });
  assert(v.play && (v.play.people || []).every((x) => x.place == null), 'a viewer without see_everyone is told nobody\'s place');
  const s = await ok('/api/recap?year=2025&scope=server');
  assert((s.play.people || []).every((x) => x.place == null), 'the server\'s year places nobody');
  eq((await ok('/api/recap?year=1999')).play ?? null, null, 'an empty year has no story');
});

await check('the year as a story: one 1080×1920 card per chapter, and a ZIP of them all', async () => {
  const png = async (path, as = 'admin') => { const r = await call(path, { as, raw: true }); return { r, b: r.status === 200 ? Buffer.from(await r.res.arrayBuffer()) : null }; };
  const { r, b } = await png('/api/recap/cards/year?year=2025', 'user');
  eq(r.status, 200); eq(r.headers.get('content-type'), 'image/png');
  eq([b.readUInt32BE(16), b.readUInt32BE(20)], [1080, 1920]);
  eq((await call('/api/recap/cards/nonsense?year=2025', { as: 'user' })).status, 404, 'no such chapter');
  // The card is drawn in the language the `finstats_lang` cookie chose, so a cached one is only good for that cookie.
  assert(/\bcookie\b/i.test(r.headers.get('vary') || ''), `vary: ${r.headers.get('vary')}`);
  const z = await call('/api/recap/cards.zip?year=2025', { as: 'user', raw: true });
  eq(z.status, 200); eq(z.headers.get('content-type'), 'application/zip');
  assert(/attachment; filename="finstats-2025\.zip"/.test(z.headers.get('content-disposition') || ''), z.headers.get('content-disposition'));
  const file = `${process.env.QA_DATA}/qa-story.zip`;
  writeFileSync(file, Buffer.from(await z.res.arrayBuffer()));
  const listing = JSON.parse(execFileSync(`${TOOLS}/qa-check`, ['zip', file], { encoding: 'utf8' }));
  assert(listing.length >= 3 && listing[0][0] === '01-year.png', JSON.stringify(listing));
  for (const [name] of listing) {
    const chapter = name.replace(/^\d+-|\.png$/g, '');
    eq((await call(`/api/recap/cards/${chapter}?year=2025`, { as: 'user', raw: true })).status, 200, `${chapter} is in the ZIP and answers on its own`);
  }
  // Whose year: a viewer's own whatever they ask; the server's for administrators only.
  const drawn = async (q, as) => { const r = await call(`/api/recap/cards/year?year=2025${q}`, { as, raw: true }); eq(r.status, 200, q); return Buffer.from(await r.res.arrayBuffer()); };
  const [ownCard, adminCard] = [await drawn('', 'user'), await drawn('', 'admin')];
  assert(!ownCard.equals(adminCard), 'the two people’s cards are the same picture, so nothing here could tell whose was drawn');
  for (const who of [ADMIN, bare(ADMIN)]) assert((await drawn(`&user_id=${who}`, 'user')).equals(ownCard), `asked for ${who}’s year, a viewer was drawn another card than their own`);
  for (const who of [USER, bare(USER)]) assert((await drawn(`&user_id=${who}`, 'admin')).equals(ownCard), `the administrator asking for ${who} was not drawn that person’s card`);
  eq((await call('/api/recap/cards/year?year=2025&scope=server', { as: 'user' })).status, 403);
  eq((await call('/api/recap/cards/year?year=2025&scope=server', { raw: true })).status, 200);
  eq((await call('/api/recap/cards/year?year=2025', { as: null })).status, 401);
});
section('Public profiles');
// The first read without an account: a stranger sees what one person published and nothing else.
const pub = (path, opts = {}) => call(path, { as: null, ...opts });
const pubTokenOf = (url) => url.split('/u/')[1];
const USER_LOGIN = sql(`select name from users where id = '${USER}'`);
const PRIVATE = [
  ...sql(`select group_concat(distinct device_name) from playbacks where user_id = '${USER}' and device_name is not null`).split(',').filter(Boolean),
  ...sql(`select group_concat(distinct client) from playbacks where user_id = '${USER}' and client is not null`).split(',').filter(Boolean),
  ...sql(`select group_concat(distinct device_id) from playbacks where user_id = '${USER}' and device_id is not null`).split(',').filter(Boolean),
  ...sql(`select group_concat(distinct remote_ip) from playbacks where user_id = '${USER}' and remote_ip is not null`).split(',').filter(Boolean),
  // The person's id by the 32 digits Jellyfin gave it, which are in it however it is written: with its server or without.
  bare(USER), 'DirectPlay', 'DirectStream', 'Transcode', '/media/', 'is_admin', 'last_login',
];
if (USER_LOGIN !== 'sam' || PRIVATE.length < 10 || !/^[0-9a-f]{32}$/.test(bare(USER))) throw new Error(`what must not reach a stranger was not read from sam's own plays: ${PRIVATE.length} things`);
// Every string a stranger is handed, wherever it sits in the answer.
const strings = (v) => typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
const sweep = (text, where) => {
  for (const n of PRIVATE.concat(HOUSEHOLD)) assert(!text.includes(n), `${JSON.stringify(n)} reached a stranger through ${where}`);
};
let pubUrl = null;
await check('the switch is off by default: nobody can publish and no link opens', async () => {
  const me = await ok('/api/me/public-profile', { as: 'user' });
  eq(me.server_enabled, false); eq(me.published, false);
  const r = await call('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: true, sections: { totals: true } } });
  eq(r.status, 409, r.text);
  eq((await pub('/api/public/' + 'A'.repeat(22))).status, 404);
});
await check('only a Jellyfin administrator switches it on, a manager cannot', async () => {
  await keyGrant(['sign_in', 'manage']);
  try { eq((await call('/api/settings', { as: 'user', method: 'PUT', body: { public_profiles: true } })).status, 403); }
  finally { await keyGrant(['sign_in']); }
  eq((await ok('/api/auth/me', { as: 'user' })).user.features.public_profiles, false, 'the menu knows it is off');
  await ok('/api/settings', { method: 'PUT', body: { public_profiles: true } });
  eq((await ok('/api/me/public-profile', { as: 'user' })).server_enabled, true);
  eq((await ok('/api/auth/me', { as: 'user' })).user.features.public_profiles, true, 'and that it is on');
});
await check('a person publishes the sections they choose, and a stranger reads exactly those', async () => {
  const saved = await ok('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: true, display_name: 'Sam S.', sections: { totals: true, habits: true } } });
  assert(saved.published && /\/u\/[A-Za-z0-9]{22}$/.test(saved.url), JSON.stringify(saved));
  pubUrl = saved.url;
  const r = await pub('/api/public/' + pubTokenOf(pubUrl));
  eq(r.status, 200, r.text);
  eq(Object.keys(r.json).sort(), ['avatar', 'habits', 'name', 'totals']);
  eq(r.json.name, 'Sam S.');
  assert(r.json.totals.plays > 0 && r.json.totals.top_series.length + r.json.totals.top_movies.length > 0, 'sam has watched something');
  assert(/noindex/.test(r.headers.get('x-robots-tag') || ''), 'not for search engines');
  sweep(r.text, 'the JSON');
  assert(!strings(r.json).some((s) => s === USER_LOGIN), 'the login name is never shown');
  // Everything turned on: still none of it.
  await ok('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: true, display_name: 'Sam S.', show_avatar: true, sections: { totals: true, habits: true, recap: true, recent: true } } });
  const all = await pub('/api/public/' + pubTokenOf(pubUrl));
  eq(Object.keys(all.json).sort(), ['avatar', 'habits', 'name', 'recap', 'recent', 'story', 'totals'].filter((k) => !['recap', 'story'].includes(k) || all.json.recap), 'every section, and the year\'s cards with the year');
  sweep(all.text, 'the JSON with every section');
  const day = Math.floor(Date.now() / 1000) - 86400;
  const tooNew = sql(`select count(*) from playbacks where user_id = '${USER}' and (active = 1 or ended_at > ${day})`);
  assert(all.json.recent.every((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.day)), 'a day, never a time');
  if (Number(tooNew)) assert(all.json.recent.length <= 10, 'at most ten');
});
await check('the page is served signed out, carries a preview, and says nothing private', async () => {
  const r = await pub(pubUrl.replace(/^https?:\/\/[^/]+/, ''), { headers: { Accept: 'text/html' } });
  eq(r.status, 200, r.text.slice(0, 200));
  assert(/^text\/html/.test(r.headers.get('content-type')), r.headers.get('content-type'));
  assert(r.text.includes('og:image') && r.text.includes('/card.png'), 'a link preview');
  assert(r.text.includes('Sam S.'), 'the chosen name in the preview');
  assert(/noindex/.test(r.headers.get('x-robots-tag') || ''), 'not for search engines');
  assert(!/\/login/.test(r.headers.get('location') || ''), 'never sent to sign in');
  sweep(r.text, 'the HTML');
  const odd = await ok('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: true, display_name: '<script>alert(1)</script>"', sections: { totals: true } } });
  const html = (await pub(odd.url.replace(/^https?:\/\/[^/]+/, ''))).text;
  assert(!html.includes('<script>alert(1)'), 'the name is escaped in the page');
  eq((await pub('/public.html')).text.includes('{{title}}'), false, 'the template itself is never served');
  await ok('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: true, display_name: 'Sam S.', show_avatar: false, sections: { totals: true, habits: true } } });
});
await check('the card is a 1200×630 PNG, drawn only from a section that is published', async () => {
  const path = pubUrl.replace(/^https?:\/\/[^/]+/, '') + '/card.png';
  const r = await pub(path, { raw: true });
  eq(r.status, 200);
  eq(r.headers.get('content-type'), 'image/png');
  assert(/public/.test(r.headers.get('cache-control') || ''), 'a chat app may keep it');
  const png = Buffer.from(await r.res.arrayBuffer());
  eq([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'a PNG');
  eq([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  const again = await pub(path, { raw: true });
  eq(Buffer.from(await again.res.arrayBuffer()).equals(png), true, 'the same card twice');
  eq((await pub(path + '?kind=recap')).status, 404, 'the recap is not published');
  eq((await pub(path + '?kind=../../etc')).status, 404);
  eq((await pub('/u/' + 'D'.repeat(22) + '/card.png')).status, 404);
});
await check('an image is served to a stranger only when the page shows it', async () => {
  const token = pubTokenOf(pubUrl);
  const a = (await pub('/api/public/' + token)).json;
  const shown = [...a.totals.top_series, ...a.totals.top_movies, ...a.totals.top_tracks].map((t) => t.image).filter(Boolean);
  assert(shown.length, 'something with a poster');
  const r = await pub(`/api/public/${token}/img/${shown[0]}`, { raw: true });
  eq(r.status, 200); assert(/^image\//.test(r.headers.get('content-type') || ''), r.headers.get('content-type'));
  const other = sql(`select id from items where type = 'Movie' and id not in (${shown.map((s) => `'${s}'`).join(',')}) limit 1`);
  assert(shown.every((s) => /^1:[0-9a-f]{32}$/.test(s)) && /^1:[0-9a-f]{32}$/.test(other), `a poster is named by the id finstats keeps: ${shown[0]}, ${other}`);
  for (const id of [other, bare(other)]) eq((await pub(`/api/public/${token}/img/${id}`)).status, 404, `a poster the page does not show (${id})`);
  // …while one it does show is the same picture by either id, so the refusal is of the title.
  eq((await pub(`/api/public/${token}/img/${bare(shown[0])}`, { raw: true })).status, 200, 'a poster the page shows, by the id Jellyfin knows it by');
  eq((await call(`/api/img/item/${other}`, { raw: true })).status, 200, 'the poster refused a stranger is there for somebody signed in');
  eq((await pub(`/api/public/${token}/avatar`)).status, 404, 'no avatar unless the owner chose one');
  eq((await pub(`/api/public/${'B'.repeat(22)}/img/${shown[0]}`)).status, 404, 'an unknown link');
});
await check('the owner\'s picture on a public profile: only when they chose it, for anybody, for an hour, and gone with the profile', async () => {
  const put = (body) => ok('/api/me/public-profile', { as: 'user', method: 'PUT', body: { display_name: 'Sam S.', sections: { totals: true, habits: true }, ...body } });
  const at = `/api/public/${pubTokenOf(pubUrl)}/avatar`;
  try {
    await put({ published: true, show_avatar: true });
    const r = await pub(at, { raw: true }); eq(r.status, 200); assert(/^image\//.test(r.headers.get('content-type') || ''), r.headers.get('content-type'));
    eq(r.headers.get('cache-control'), 'public, max-age=3600'); assert(/noindex/.test(r.headers.get('x-robots-tag') || ''), 'not for search engines');
    await put({ published: true, show_avatar: false }); eq((await pub(at)).status, 404, 'switched off');
    await put({ published: false, show_avatar: true }); eq((await pub(at)).status, 404, 'a profile taken down');
  } finally { await put({ published: true, show_avatar: false }); }
});
await check('publishing takes a session: a key cannot make anything public', async () => {
  const k = await mint('qa publish', { as: 'user' });
  const r = await call('/api/me/public-profile', { ...bearer(k.json.key), method: 'PUT', body: { published: true, sections: { totals: true } } });
  eq(r.status, 403, r.text);
  eq((await call('/api/me/public-profile/reset', { ...bearer(k.json.key), method: 'POST', body: {} })).status, 403);
  await call(`/api/keys/${k.json.id}`, { as: 'user', method: 'DELETE' });
});
await check('a reset, an unpublish, an administrator and the switch each close the link with the same 404', async () => {
  const old = pubTokenOf(pubUrl);
  const unknown = await pub('/api/public/' + 'C'.repeat(22));
  eq(unknown.status, 404);
  const reset = await ok('/api/me/public-profile/reset', { as: 'user', method: 'POST', body: {} });
  const fresh = pubTokenOf(reset.url);
  assert(fresh && fresh !== old, 'a new link');
  const gone = await pub('/api/public/' + old);
  eq(gone.status, 404); eq(gone.text, unknown.text, 'an old link reads like one that never was');
  eq((await pub('/api/public/' + fresh)).status, 200);
  // The administrators' list, and their way to take it down.
  const list = await ok('/api/public-profiles');
  const row = list.profiles.find((p) => p.user_id === USER);
  assert(row && row.published && row.sections.totals, JSON.stringify(list));
  eq((await call('/api/public-profiles', { as: 'user' })).status, 403);
  await ok(`/api/public-profiles/${USER}`, { method: 'DELETE' });
  const down = await pub('/api/public/' + fresh);
  eq(down.status, 404); eq(down.text, unknown.text);
  eq((await ok('/api/me/public-profile', { as: 'user' })).published, false, 'the owner sees it was taken down');
  // Published again, then the switch: everything closes, and the owner's choice is kept for later.
  await ok('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: true, display_name: 'Sam S.', sections: { totals: true } } });
  eq((await pub('/api/public/' + fresh)).status, 200);
  await ok('/api/settings', { method: 'PUT', body: { public_profiles: false } });
  const off = await pub('/api/public/' + fresh);
  eq(off.status, 404); eq(off.text, unknown.text);
  eq((await pub('/u/' + fresh)).status, 404, 'the page too');
  eq((await ok('/api/me/public-profile', { as: 'user' })).published, true, 'kept for when the switch comes back');
  await ok('/api/settings', { method: 'PUT', body: { public_profiles: true } });
  eq((await pub('/api/public/' + fresh)).status, 200);
  pubUrl = reset.url;
});
await check('a published year is the whole story: every chapter as a card and a ZIP, signed out, naming nobody', async () => {
  const base = pubUrl.replace(/^https?:\/\/[^/]+/, '');
  const token = pubTokenOf(pubUrl);
  eq((await pub(`${base}/recap/year`)).status, 404, 'not published yet');
  eq((await pub(`${base}/recap.zip`)).status, 404);
  await ok('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: true, display_name: 'Sam S.', sections: { totals: true, recap: true } } });
  try {
    const a = await pub('/api/public/' + token);
    assert(a.json.recap && a.json.recap.label && a.json.recap.whose === 'Sam S.', JSON.stringify(a.json.recap).slice(0, 200));
    sweep(a.text, 'the published year');
    const card = await pub(`${base}/recap/year`, { raw: true });
    eq(card.status, 200); eq(card.headers.get('content-type'), 'image/png');
    const b = Buffer.from(await card.res.arrayBuffer());
    eq([b.readUInt32BE(16), b.readUInt32BE(20)], [1080, 1920]);
    assert(/public/.test(card.headers.get('cache-control') || ''), 'a chat app may keep it');
    assert(!/accept-language/i.test(card.headers.get('vary') || ''), `a published card is drawn in one language, whoever asks: ${card.headers.get('vary')}`);
    eq((await pub(`${base}/recap/nonsense`)).status, 404);
    const z = await pub(`${base}/recap.zip`, { raw: true });
    eq(z.status, 200); eq(z.headers.get('content-type'), 'application/zip');
    const file = `${process.env.QA_DATA}/qa-public-story.zip`;
    writeFileSync(file, Buffer.from(await z.res.arrayBuffer()));
    const names = JSON.parse(execFileSync(`${TOOLS}/qa-check`, ['zip', file], { encoding: 'utf8' })).map(([name]) => name);
    eq(names[0], '01-year.png');
    // Every poster a story card draws can be fetched, and only those.
    for (const n of names) eq((await pub(`${base}/recap/${n.replace(/^\d+-|\.png$/g, '')}`, { raw: true })).status, 200, n);
  } finally {
    await ok('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: true, display_name: 'Sam S.', sections: { totals: true } } });
  }
});
await check('what was published, changed and reset is in the audit log', async () => {
  const kinds = (await ok('/api/audit')).kinds;
  for (const k of ['profile_published', 'profile_changed', 'profile_unpublished', 'profile_link_reset']) assert(kinds.includes(k), `${k} missing from ${kinds}`);
  const took = (await ok('/api/audit?kind=profile_unpublished')).rows.find((r) => r.user_name === 'alex');
  assert(took && took.target === USER, 'the administrator taking a profile down is on record');
  await ok('/api/settings', { method: 'PUT', body: { public_profiles: false } });   // back to how an install starts
});

section('The trash, in every reading of history');
await check('a play in the trash is out of the overview, the title page, the recap and the public profile, and an undo brings each back', async () => {
  // One of sam's films, ended long enough ago for the public profile (a day late) to count it.
  const old = Math.floor(Date.now() / 1000) - 3 * 86400;
  const [id, item, year] = sql(`select id || '|' || item_id || '|' || strftime('%Y', started_at, 'unixepoch', 'localtime') from playbacks where user_id = '${USER}' and active = 0 and item_type = 'Movie' and ended_at < ${old} order by id limit 1`).split('|');
  assert(id, 'sam has no old film to delete');
  await ok('/api/settings', { method: 'PUT', body: { public_profiles: true } });
  const pubLink = (await ok('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: true, display_name: 'Sam S.', sections: { totals: true } } })).url;
  const counts = async () => ({
    overview: (await ok('/api/stats/overview?days=0')).totals.plays,
    title: (await ok(`/api/items/${item}?days=0`)).totals.plays,
    recap: (await ok(`/api/recap?year=${year}&user_id=${USER}`)).totals.plays,
    public: (await pub('/api/public/' + pubTokenOf(pubLink))).json.totals.plays,
  });
  // The public profile keeps the fingerprint of its plays a few seconds (one computation for requests arriving together),
  // so it says the change within seconds rather than at once: wait for it, never more than six.
  const settled = async (want) => {
    for (let i = 0; i < 60; i++) {
      const got = await counts();
      if (JSON.stringify(got) === JSON.stringify(want)) return got;
      await new Promise((r) => setTimeout(r, 100));
    }
    return counts();
  };
  const before = await counts();
  eq((await call(`/api/activity/${id}`, { method: 'PUT', body: { deleted: true } })).status, 200);
  try {
    const less = Object.fromEntries(Object.entries(before).map(([k, v]) => [k, v - 1]));
    eq(await settled(less), less, 'a play in the trash is still counted somewhere');
  } finally {
    eq((await call(`/api/activity/${id}`, { method: 'PUT', body: { deleted: false } })).status, 200);
  }
  eq(await settled(before), before, 'the undo did not bring the play back everywhere');
});

section('Simple view: what its cards read');
await check('top titles rank by distinct viewers with sort=users, ties by plays; a list of people keeps its own order', async () => {
  for (const kind of ['movies', 'series', 'music', 'clients', 'libraries']) {
    const rows = (await ok(`/api/stats/top?kind=${kind}&days=0&limit=20&sort=users`)).rows;
    const key = rows.map((x) => [x.users, x.plays]);
    const sorted = [...key].sort((a, b) => b[0] - a[0] || b[1] - a[1]);
    eq(key, sorted, `${kind} with sort=users is not by viewers, then plays`);
  }
  const anyMovie = Number(sql("select count(*) from (select item_id from playbacks where item_type = 'Movie' group by item_id having count(distinct user_id) > 1)"));
  const first = (await ok('/api/stats/top?kind=movies&days=0&limit=1&sort=users')).rows[0];
  assert(!anyMovie || first.users > 1, 'a film more than one person watched exists, and the top of the list has one viewer');
  const people = (await ok('/api/stats/top?kind=users&days=0&limit=20&sort=users')).rows.map((x) => x.watch_s);
  eq(people, [...people].sort((a, b) => b - a), 'people ranked by viewers did not fall back to watch time');
  // Somebody who sees only their own plays is every title's only viewer.
  const mine = (await ok('/api/stats/top?kind=movies&days=0&limit=20&sort=users', { as: 'user' })).rows;
  assert(mine.every((x) => x.users === 1), `the user's own list counts other viewers: ${mine.map((x) => x.users)}`);
});

await check('watched=1 lists only plays that count as seen on a profile (completion of 0.8 or more), counted the same way, and scoped', async () => {
  const all = await ok('/api/activity?days=0&per_page=200&watched=1');
  assert(all.rows.length > 0, 'the generated history has no watched play');
  assert(all.rows.every((x) => x.completion != null && x.completion >= 0.8), `a play short of 0.8 in the list: ${all.rows.filter((x) => !(x.completion >= 0.8)).map((x) => x.completion)}`);
  const seen = Number(sql(`select count(*) from playbacks p left join items i on i.id = p.item_id where p.deleted_at is null and min(1.0, coalesce(p.position_s, p.duration_s) * 1.0 / nullif(coalesce(p.runtime_s, i.runtime_s), 0)) >= 0.8`));
  eq(all.total, seen, 'the total is not the plays that went far enough');
  assert(all.total < (await ok('/api/activity?days=0&per_page=1')).total, 'watched=1 narrowed nothing');
  const mine = await ok('/api/activity?days=0&per_page=200&watched=1', { as: 'user' });
  assert(mine.rows.length > 0, 'the person has no watched play, so "all of them are theirs" says nothing');
  assert(mine.rows.every((x) => x.user_id === USER), 'somebody else\'s play in the user\'s watched list');
});

await check('the peak says the most transcodes, direct streams and direct plays at once, none above the peak', async () => {
  const c = (await ok('/api/stats/insights?days=0')).concurrency;
  hasKeys(c, ['peak', 'peak_transcodes', 'peak_direct_streams', 'peak_direct_plays'], 'concurrency');
  for (const k of ['peak_transcodes', 'peak_direct_streams', 'peak_direct_plays']) assert(Number.isInteger(c[k]) && c[k] >= 0 && c[k] <= c.peak, `${k} is ${c[k]} against a peak of ${c.peak}`);
  for (const [k, m] of [['peak_direct_plays', 'DirectPlay'], ['peak_transcodes', 'Transcode']])
    if (Number(sql(`select count(*) from playbacks where play_method = '${m}' and deleted_at is null and ended_at > started_at`))) assert(c[k] >= 1, `there are ${m} plays and ${k} is 0`);
  const mine = (await ok('/api/stats/insights?days=0', { as: 'user' })).concurrency;
  assert(mine.peak_direct_plays <= mine.peak && mine.peak <= c.peak, 'the user\'s peak is not their own');
});

await check('every library says how many films, shows, seasons, episodes, artists, albums and tracks it holds, as the database does', async () => {
  const libs = (await ok('/api/libraries?days=0')).libraries;
  const keys = ['movie_count', 'series_count', 'season_count', 'episode_count', 'artist_count', 'album_count', 'track_count'];
  for (const l of libs) {
    hasKeys(l, keys, l.name);
    const db = sql(`select sum(type='Movie') || ',' || sum(type='Series') || ',' || sum(type='Season') || ',' || sum(type='Episode') || ',' || count(distinct case when type='Audio' then album_artist end) || ',' || sum(type='MusicAlbum') || ',' || sum(type='Audio') from items where library_id = '${l.id}' and removed = 0`);
    eq(keys.map((k) => l[k]).join(','), db.split(',').map((x) => Number(x || 0)).join(','), `${l.name}: the counts are not the library's`);
  }
  assert(libs.some((l) => l.season_count > 0) && libs.some((l) => l.track_count > 0), 'the generated libraries have no seasons or no tracks');
  // What a library holds is the same for everyone; only the plays are scoped.
  const mine = (await ok('/api/libraries?days=0', { as: 'user' })).libraries;
  eq(mine.map((l) => keys.map((k) => l[k]).join(',')), libs.map((l) => keys.map((k) => l[k]).join(',')), 'the counts differ for a user');
});

await check('recently added by kind: films, shows or music alone, newest first, folded as the shelf folds', async () => {
  const want = { movies: ['item', 'Movie'], shows: ['episodes', 'Episode'], music: ['item', 'MusicAlbum'] };
  for (const [kind, [k, type]] of Object.entries(want)) {
    const items = (await ok(`/api/library/recent?limit=60&kind=${kind}`)).items;
    assert(items.length > 0, `nothing recently added for ${kind}`);
    assert(items.every((x) => x.kind === k && x.type === type), `${kind}: ${[...new Set(items.map((x) => x.type))]}`);
    const at = items.map((x) => x.added_at);
    eq(at, [...at].sort((a, b) => b - a), `${kind} is not newest first`);
  }
  const all = (await ok('/api/library/recent?limit=60&kind=nonsense')).items;
  eq(all, (await ok('/api/library/recent?limit=60')).items, 'an unknown kind is not every kind');
});

await check('insights answer only the parts asked for, the same as in the whole answer', async () => {
  const all = await ok('/api/stats/insights?days=0');
  const peak = await ok('/api/stats/insights?days=0&parts=concurrency');
  eq(Object.keys(peak), ['concurrency']);
  eq(peak.concurrency, all.concurrency, 'the peak alone is not the peak of the whole answer');
  eq(Object.keys(await ok('/api/stats/insights?days=0&parts=genres,network,nonsense')).sort(), ['genres', 'network']);
  eq(Object.keys(await ok('/api/stats/insights?days=0&parts=nonsense')).sort(), Object.keys(all).sort(), 'nothing known is everything');
});

await check('a breakdown splits plays by one thing and by another, adds up to what the other pages say, and is scoped', async () => {
  const minPlay = "coalesce((select json_extract(value,'$.min_play_s') from settings where key='settings'), 0)";
  const counted = (where) => Number(sql(`select count(*) from playbacks p where p.deleted_at is null and p.duration_s >= ${minPlay} and ${where}`));
  const sum = (rows) => rows.reduce((n, r) => n + r.plays, 0);
  const clients = await ok('/api/stats/split?group=client&by=type&days=0&limit=50');
  eq(clients.keys, ['Movie', 'Episode', 'Audio', 'Other']);
  eq(sum(clients.rows), counted('p.client is not null'), 'the apps do not add up to their plays');
  for (const r of clients.rows) eq(Object.values(r.by).reduce((n, [p]) => n + p, 0), r.plays, `${r.name}: its kinds do not add up to it`);
  const plays = clients.rows.map((r) => r.plays);
  eq(plays, [...plays].sort((a, b) => b - a), 'the apps are not ranked by plays');
  const watch = (await ok('/api/stats/split?group=user&by=method&days=0&sort=watch')).rows.map((r) => r.watch_s);
  eq(watch, [...watch].sort((a, b) => b - a), 'sort=watch does not rank by time watched');
  const methods = (await ok('/api/stats/split?group=user&by=method&days=0')).rows;
  eq(Object.keys(methods[0].by), ['DirectPlay', 'DirectStream', 'Transcode']);
  eq(sum(await ok('/api/stats/split?group=source_resolution&days=0&limit=50').then((d) => d.rows)), counted('(p.width is not null or p.height is not null)'), 'the resolutions are not the plays that have one');
  eq(sum((await ok('/api/stats/split?group=stream_resolution&days=0&limit=50')).rows), counted('(p.width is not null or p.height is not null)'), 'a transcode changed how many plays have a resolution');
  // The days add up to the overview's own count, and the months run to this one.
  const days = await ok('/api/stats/split?group=day&by=method&days=30');
  eq(sum(days.rows), (await ok('/api/stats/overview?days=30')).totals.plays, 'the days do not add up to the overview');
  const months = (await ok('/api/stats/split?group=month&days=365')).rows.map((r) => r.date);
  eq(months.at(-1), sql("select strftime('%Y-%m', 'now', 'localtime')"), 'the months do not end at this one');
  for (let i = 1; i < months.length; i++) { const [y, m] = months[i - 1].split('-').map(Number); eq(months[i], m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`, 'a month is missing'); }
  // Without see_everyone a breakdown by person is the caller alone.
  const mine = (await ok('/api/stats/split?group=user&days=0', { as: 'user' })).rows;
  eq(mine.map((r) => r.id), [USER], 'the user sees other people in a breakdown');
  for (const bad of ['group=nonsense', 'group=p.client', '']) eq((await call(`/api/stats/split?${bad}`)).status, 400, bad || 'no group');
});

await check('each day of the peak says the most of each way of playing at once, none above that day\'s peak', async () => {
  const series = (await ok('/api/stats/insights?days=30&parts=concurrency')).concurrency.series;
  assert(series.some((b) => b.peak > 0), 'no day with a play');
  for (const b of series) {
    eq(Object.keys(b.by).sort(), ['DirectPlay', 'DirectStream', 'Transcode'], b.date);
    assert(Object.values(b.by).every((n) => n >= 0 && n <= b.peak), `${b.date}: ${JSON.stringify(b.by)} against ${b.peak}`);
  }
});

await check('everybody signed in is told the address FinStats is reached at, as the settings hold it', async () => {
  const was = (await ok('/api/settings')).public_url || '';
  try {
    eq((await call('/api/settings', { method: 'PUT', body: { public_url: 'https://stats.example.com/' } })).status, 200);
    for (const as of ['admin', 'user']) eq((await ok('/api/auth/me', { as })).user.public_url ?? null, 'https://stats.example.com', as);
  } finally {
    await call('/api/settings', { method: 'PUT', body: { public_url: was } });
  }
  eq((await ok('/api/auth/me', { as: 'user' })).user.public_url ?? null, was.replace(/\/+$/, '') || null, 'put back');
});

await check('a profile is one answer: who or which, and plays and time today, over 7 and 30 days and ever, as the lists count them', async () => {
  const d = await ok(`/api/stats/spans?user_id=${ADMIN}`);
  eq(d.user.id, ADMIN); eq(d.library, null);
  eq(d.spans.map((x) => x.days), [1, 7, 30, 0]);
  for (const sp of d.spans) {
    const row = (await ok(`/api/users?days=${sp.days}`)).users.find((u) => u.id === ADMIN);
    eq([sp.plays, sp.watch_s], [row.plays, row.watch_s], `${sp.days} days`);
  }
  const lib = sql('select library_id from playbacks where library_id is not null group by library_id order by count(*) desc limit 1');
  const l = await ok(`/api/stats/spans?library_id=${lib}`);
  eq(l.library.id, lib);
  eq(l.spans[3].plays, (await ok('/api/libraries?days=0')).libraries.find((x) => x.id === lib).plays, 'all time, as the list says');
  for (const who of [ADMIN, bare(ADMIN)]) {
    const theirs = await ok(`/api/stats/spans?user_id=${who}`, { as: 'user' });
    eq(theirs.user.id, USER, `a person without see_everyone asked about somebody else (${who}) is answered about themselves`);
    eq((await ok(`/api/stats/spans?user_id=${who}`)).user.id, ADMIN, `the administrator asking about ${who}`);
  }
});

section('Speed (median of 7, on ~3,300 plays; budget 150 ms, 400 ms for the heavy ones)');
const timings = [];
for (const [path, , o = {}] of ENDPOINTS) {
  const ms = []; for (let i = 0; i < 7; i++) ms.push((await call(path, { as: 'as' in o ? o.as : 'admin' })).ms);
  ms.sort((a, b) => a - b); timings.push({ path: path.replace(/[0-9a-f]{32}/g, ':id'), median: ms[3], worst: ms[6], budget: o.slow ? 400 : 150 });
}
timings.sort((a, b) => b.median - a.median);
for (const t of timings.slice(0, 6)) console.log(`    ${t.median.toFixed(1).padStart(7)} ms  (worst ${t.worst.toFixed(0)})  ${t.path}`);
await check(`all ${timings.length} endpoints are inside their budget`, async () => {
  const slow = timings.filter((t) => t.median > t.budget); assert(!slow.length, slow.map((t) => `${t.path}: ${t.median.toFixed(0)} ms > ${t.budget}`).join('\n'));
  return `slowest ${timings[0].median.toFixed(0)} ms`;
});
// ---------------------------------------------------------------- security: places and impossible travel
await check('the security overview has the keys the page reads, and places add up', async () => {
  const r = await call('/api/security?days=0'); eq(r.status, 200);
  hasKeys(r.json, ['database', 'places', 'countries', 'failed', 'now_playing', 'open_alerts', 'home_known', 'can_manage', 'addresses_without_place']);
  assert(r.json.database && r.json.database.kind, 'no database loaded (is there one in qa/.cache/geoip?)');
  assert(r.json.places.length >= 8, `only ${r.json.places.length} places`);
  const home = r.json.places.filter((p) => p.home); eq(home.length, 1, 'home is one dot'); eq(home[0].city, 'London');
  for (const p of r.json.places) { hasKeys(p, ['label', 'latitude', 'longitude', 'plays', 'sign_ins', 'users', 'last_seen'], 'place'); eq(p.users.reduce((n, u) => n + u.plays, 0), p.plays, `plays of ${p.label}`); }
  eq(r.json.countries.reduce((n, c) => n + c.plays, 0), r.json.places.reduce((n, p) => n + p.plays, 0), 'countries and places disagree');
  assert(r.json.failed.length === 4 && r.json.failed.every((f) => f.attempts > 0), 'failed sign-ins from outside');
});
await check('addresses without a place are counted for the people and the days the map is narrowed to', async () => {
  // The count ignored both: a person's map said "3 addresses have no place" about everybody's plays, of all time.
  const ip = '192.0.2.231', w = (q) => execFileSync('sqlite3', [process.env.QA_DB, q]);
  eq(sql(`select count(*) from playbacks where remote_ip = '${ip}'`), '0', 'the address this check plants is somebody’s already');
  const old = Math.floor(Date.now() / 1000) - 200 * 86400;
  const n = async (q) => (await call(`/api/security?${q}`)).json.addresses_without_place;
  const views = ['days=0', 'days=30', `days=0&user_id=${USER}`, `days=0&user_id=${ADMIN}`, `days=0&user_id=${bare(USER)}`, `days=0&user_id=${bare(ADMIN)}`];
  const before = await Promise.all(views.map(n));
  w(`INSERT INTO playbacks(source, source_id, active, user_id, user_name, item_id, item_name, item_type, started_at, ended_at, duration_s, paused_s, pause_count, seek_count, remote_ip, is_local)
     VALUES ('qa', 'qa-unplaced', 0, '${USER}', 'qa', '${kept('qaunplaceditem')}', 'Big Buck Bunny', 'Movie', ${old}, ${old + 600}, 600, 0, 0, 0, '${ip}', 0);
     INSERT OR REPLACE INTO ip_locations(ip, looked_up_at) VALUES ('${ip}', 0);`);
  try {
    const after = await Promise.all(views.map(n));
    eq(after.map((v, i) => v - before[i]), [1, 0, 1, 0, 1, 0], `${views.join(' | ')}: one old play by one person, from an address with no place`);
  } finally { w(`DELETE FROM playbacks WHERE source_id = 'qa-unplaced'; DELETE FROM ip_locations WHERE ip = '${ip}';`); }
});
await check('impossible travel and new countries are found, once', async () => {
  const r = await call('/api/security/alerts?status=all&per_page=100'); eq(r.status, 200);
  const rows = r.json.rows, travel = rows.filter((a) => a.kind === 'impossible_travel');
  const ny = travel.find((a) => a.details.to.place.startsWith('New York')); assert(ny, 'home → New York in 20 minutes was not reported');
  eq(ny.severity, 'high'); eq(ny.details.from.home, true); assert((ny.details.overlap || ny.details.speed_kmh > 900) && ny.details.distance_km > 5000, JSON.stringify(ny.details));   // the generated plays around it decide whether it overlaps
  assert(travel.some((a) => a.details.overlap && a.details.speed_kmh === null), 'two places at once was not reported');
  assert(rows.some((a) => a.kind === 'new_country' && a.details.country_code === 'ES'), 'first time in Spain was not reported');
  assert(!rows.some((a) => a.kind === 'impossible_travel' && a.details.distance_km < 500), 'an alert under the minimum distance');
  eq(new Set(rows.map((a) => a.kind + a.user_id + a.at)).size, rows.length, 'an alert is doubled');
});
await check('alerts narrowed to several people are each person’s alerts together, as the page’s person picker asks', async () => {
  // The picker sends `user_id=a,b`; read as one id it matched nobody, and the card said nothing needed a look.
  const all = (await call('/api/security/alerts?status=all&per_page=100')).json.rows;
  const people = [...new Set(all.map((a) => a.user_id))];
  assert(people.length >= 2, `alerts about ${people.length} people, so this proves nothing`);
  const count = async (ids) => (await call(`/api/security/alerts?status=all&per_page=100&user_id=${ids.join(',')}`)).json.total;
  // Each alone is their own alerts, and there are some: two nothings add up to nothing as well as two people do.
  assert(all.length < 100, 'more alerts than one page, so the list cannot be counted by person');
  for (const p of people.slice(0, 2)) {
    assert(/^1:[0-9a-f]{32}$/.test(p), `an alert names its person by the id finstats keeps: ${p}`);
    eq(await count([p]), all.filter((a) => a.user_id === p).length, 'one person’s alerts');
    assert(await count([p]) > 0, 'a person with alerts has none when asked for alone');
    eq(await count([bare(p)]), await count([p]), 'the same person, asked by the id Jellyfin knows them by');
  }
  eq(await count(people.slice(0, 2)), (await count([people[0]])) + (await count([people[1]])), 'two people are not both their alerts');
  eq(await count([people[0], bare(people[1])]), await count(people.slice(0, 2)), 'one named each way');
});
await check('resolving with a mute answers the pair, reopening undoes it, and only managers may', async () => {
  const open = (await call('/api/security/alerts')).json; const a = open.rows.find((x) => x.kind === 'impossible_travel'); assert(a, 'no open travel alert');
  eq((await call(`/api/security/alerts/${a.id}/resolve`, { as: 'user', method: 'POST', body: {} })).status, 403);
  const done = await call(`/api/security/alerts/${a.id}/resolve`, { method: 'POST', body: { note: 'a VPN', mute: true } }); eq(done.status, 200);
  const after = (await call('/api/security/alerts?status=resolved&per_page=100')).json.rows.find((x) => x.id === a.id);
  eq([after.note, after.muted, after.resolved_by], ['a VPN', true, 'alex']);
  assert(!(await call('/api/security/alerts')).json.rows.some((x) => x.kind === 'impossible_travel' && x.details.pair === a.details.pair && x.user_id === a.user_id), 'the same pair is still open');
  // 2.0.3: resolving it again (a note added, no mute box) un-muted the pair; only reopening may.
  eq((await call(`/api/security/alerts/${a.id}/resolve`, { method: 'POST', body: { note: 'a VPN, checked' } })).status, 200);
  const again = (await call('/api/security/alerts?status=resolved&per_page=100')).json.rows.find((x) => x.id === a.id);
  eq([again.note, again.muted], ['a VPN, checked', true], 'resolving again un-muted the pair');
  eq((await call(`/api/security/alerts/${a.id}/reopen`, { method: 'POST' })).status, 200);
  eq((await call('/api/security/alerts/999999/resolve', { method: 'POST', body: {} })).status, 404);
});
await check('a key cannot resolve a single alert, as it cannot resolve them all', async () => {
  // An alert can be about the key's own misuse: resolving it outlives the key, so it takes a signed-in browser.
  const made = await mint('qa alert key');
  eq(made.status, 201, made.text);
  try {
    const a = (await call('/api/security/alerts')).json.rows[0];
    assert(a, 'no open alert to try it on');
    const r = await call(`/api/security/alerts/${a.id}/resolve`, { ...bearer(made.json.key), method: 'POST', body: {} });
    eq(r.status, 403, `a key resolved an alert: ${r.text}`);
    assert((await call('/api/security/alerts')).json.rows.some((x) => x.id === a.id), 'the alert is no longer open');
  } finally {
    await call(`/api/keys/${made.json.id}`, { method: 'DELETE' });
  }
});
await check('places are for people who may see the network and everyone: nobody else, nothing without a session', async () => {
  for (const p of ['/api/security', '/api/security/alerts']) { eq((await call(p, { as: 'user' })).status, 403, p); eq((await call(p, { as: null })).status, 401, p); }
  for (const p of ['/api/security/alerts/resolve-all', '/api/security/database']) eq((await call(p, { as: 'user', method: 'POST' })).status, 403, p);
  eq((await call('/api/security/alerts/resolve-all', { method: 'POST', origin: 'https://evil.example' })).status, 403, 'cross-site write');
});
await check('travel settings are validated, and hostile input never breaks the security endpoints', async () => {
  eq((await call('/api/settings', { method: 'PUT', body: { travel_speed_kmh: 5 } })).status, 400);
  eq((await call('/api/settings', { method: 'PUT', body: { travel_min_km: 100000 } })).status, 400);
  for (const p of ["/api/security?user_id=' OR 1=1--", '/api/security?days=-5', '/api/security/alerts?status=%00&page=-3&per_page=99999', '/api/security/alerts?user_id=' + 'a'.repeat(5000)]) assert((await call(p)).status < 500, p);
  const r = await call('/api/security?days=0'); assert(r.ms < 300, `${r.ms.toFixed(0)} ms`);
});
// ---------------------------------------------------------------- languages: is it dubbed?
await check('a file lists every audio and subtitle language, a show says how far its dub goes', async () => {
  const { execFileSync } = await import('node:child_process');
  const q = (sql) => execFileSync('sqlite3', [process.env.QA_DB, sql]).toString().trim();
  const film = q("SELECT id FROM items WHERE type = 'Movie' AND audio_languages LIKE '%fra%' LIMIT 1"), show = q("SELECT id FROM items WHERE type = 'Series' AND name = 'Tiny Giants'");
  const f = (await call(`/api/items/${film}?days=0`)).json.item; eq(f.audio_languages, ['fra', 'eng']); eq(f.subtitle_languages, ['eng', 'fra', 'nor']); assert(!('language_coverage' in f), 'a film has no coverage');
  const d = (await call(`/api/items/${show}?days=0`)).json; const cov = d.item.language_coverage;
  eq(cov.episodes, 26); eq(cov.audio, [{ code: 'jpn', episodes: 26 }, { code: 'eng', episodes: 13 }]);
  eq(d.seasons[0].episodes[0].audio_languages, ['jpn', 'eng']); eq(d.seasons[1].episodes[0].audio_languages, ['jpn']);
  const lib = (await call('/api/library/insights')).json; assert(lib.audio_languages.some((l) => l.name === 'jpn' && l.count === 29), JSON.stringify(lib.audio_languages)); hasKeys(lib, ['subtitle_languages']);
});
await check('the library make-up counts the libraries picked: one, several, all, and an unknown one as nothing', async () => {
  const ids = sql("select id from libraries where removed = 0 and exists (select 1 from items i where i.library_id = libraries.id and i.size_bytes is not null) order by name limit 2").split('\n');
  assert(ids.length === 2, 'the seed needs two libraries with files');
  const files = async (q) => (await call('/api/library/insights' + q)).json.totals;
  const [a, b, both, all, none] = [await files(`?library_id=${ids[0]}`), await files(`?library_id=${ids[1]}`), await files(`?library_id=${ids[0]},${ids[1]}`), await files(''), await files('?library_id=no-such-library')];
  eq(both.files, a.files + b.files); eq(both.size_bytes, a.size_bytes + b.size_bytes);
  eq(sql(`select count(*) from items where removed = 0 and size_bytes is not null and library_id in ('${ids[0]}', '${ids[1]}')`), String(both.files));
  assert(all.files >= both.files, 'all libraries hold fewer files than two of them'); eq(none.files, 0);
  // Spelt with dashes and in capitals, the way Jellyfin writes an id, it is the same library.
  const dashed = bare(ids[0]).toUpperCase().replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
  assert(a.files > 0 && a.files !== b.files, 'the two libraries hold as many files, so one cannot be told from the other');
  eq((await files(`?library_id=${dashed}`)).files, a.files, dashed);
  eq((await files(`?library_id=1:${dashed}`)).files, a.files, 'the same, with its server in front');
  eq((await files(`?library_id=2:${dashed}`)).files, 0, 'the same id on another server is no library here');
});
// ---------------------------------------------------------------- connections: Sonarr, Radarr, Seerr, torrent clients
const ARR = process.env.ARR_BASE;
const SECRETS = ['qa-sonarr-key', 'qa-radarr-key', 'qa-radarr4k-key', 'qa-seerr-key'];
await check('connections are listed with their state and never with their secret', async () => {
  const r = await call('/api/services'); eq(r.status, 200); hasKeys(r.json, ['services', 'kinds']); eq(r.json.kinds.length, 3);
  eq(r.json.services.map((s) => s.kind), ['sonarr', 'radarr', 'seerr']);
  for (const s of r.json.services) { hasKeys(s, ['id', 'name', 'url', 'has_secret', 'enabled', 'version', 'last_ok_at', 'last_error'], s.kind); eq(s.has_secret, true); assert(!('secret' in s), 'a secret field'); }
  for (const secret of SECRETS) assert(!r.text.includes(secret), `${secret} is in the answer`);
});
await check('every kind of service passes its connection test, with the version it reports', async () => {
  const want = { sonarr: '4.0.9.2244', radarr: '5.11.0.9244', seerr: '2.3.0' };
  for (const s of (await call('/api/services')).json.services) {
    const t = await call('/api/services/test', { method: 'POST', body: { id: s.id } }); eq(t.status, 200, `${s.kind}: ${t.text}`); eq(t.json.version, want[s.kind], s.kind);
  }
});
await check('a wrong key, a wrong password, a wrong kind, a redirect and a dead address are each explained, and nothing is saved', async () => {
  const before = (await call('/api/services')).json.services.length;
  const tries = [
    [{ kind: 'sonarr', url: `${ARR}/sonarr`, secret: 'nope' }, /refused the API key/],
    [{ kind: 'seerr', url: `${ARR}/seerr`, secret: 'nope' }, /refused the API key/],
    [{ kind: 'radarr', url: `${ARR}/sonarr`, secret: 'qa-sonarr-key' }, /as Sonarr, not as Radarr/],
    [{ kind: 'sonarr', url: `${ARR}/moved`, secret: 'qa-sonarr-key' }, /redirect to .*\/sonarr.*follows no redirects/],
    [{ kind: 'sonarr', url: 'http://127.0.0.1:9', secret: 'k' }, /Could not connect/],
    [{ kind: 'sonarr', url: `${ARR}/nothing`, secret: 'qa-sonarr-key' }, /404/],
  ];
  for (const [body, why] of tries) { const r = await call('/api/services', { method: 'POST', body }); eq(r.status, 502, JSON.stringify(body)); assert(why.test(r.json.error), `${body.kind}: ${r.json.error}`); assert(!r.text.includes(body.secret) || body.secret.length < 3, 'the secret is echoed'); }
  for (const body of [{ kind: 'sonarr', url: 'http://user:pw@127.0.0.1:8989', secret: 'k' }, { kind: 'sonarr', url: `${ARR}/sonarr?apikey=x`, secret: 'k' }, { kind: 'sonarr', url: 'ftp://nas', secret: 'k' }, { kind: 'plex', url: ARR, secret: 'k' }, { kind: 'sonarr', url: `${ARR}/sonarr` }])
    eq((await call('/api/services', { method: 'POST', body })).status, 400, JSON.stringify(body));
  eq((await call('/api/services')).json.services.length, before, 'something was saved');
  const seen = await (await fetch(`${ARR}/__seen`)).json();
  assert(!seen.some((q) => q.path.startsWith('/sonarr') && q.method !== 'GET'), 'Sonarr was sent something other than GET');
});
await check('a second Radarr gets its own name, can be edited without retyping the key, and goes away completely', async () => {
  const made = await call('/api/services', { method: 'POST', body: { kind: 'radarr', url: `${ARR}/radarr4k/`, secret: 'qa-radarr4k-key' } }); eq(made.status, 200, made.text);
  const mine = made.json.services.find((s) => s.url.endsWith('/radarr4k')); eq(mine.name, 'Radarr 2'); assert(mine.last_ok_at > 0 && mine.version, 'not marked as connected');
  const renamed = await call(`/api/services/${mine.id}`, { method: 'PUT', body: { name: 'Radarr 4K', enabled: false } }); eq(renamed.status, 200, renamed.text);
  const now = renamed.json.services.find((s) => s.id === mine.id); eq([now.name, now.enabled, now.has_secret], ['Radarr 4K', false, true]);
  eq((await call(`/api/services/${mine.id}`, { method: 'PUT', body: { kind: 'sonarr' } })).json.services.find((s) => s.id === mine.id).kind, 'radarr', 'a connection changed its kind');
  eq((await call(`/api/services/${mine.id}`, { method: 'PUT', body: { secret: 'wrong', enabled: true } })).status, 502, 'a wrong key was saved');
  eq((await call(`/api/services/${mine.id}`, { method: 'DELETE' })).status, 200); eq((await call(`/api/services/${mine.id}`, { method: 'DELETE' })).status, 404);
});
await check('pointed at another instance, a connection forgets what it read there; renamed or re-slashed, it keeps it', async () => {
  const made = await call('/api/services', { method: 'POST', body: { kind: 'radarr', url: `${ARR}/radarr4k/`, secret: 'qa-radarr4k-key' } }); eq(made.status, 200, made.text);
  const id = made.json.services.find((s) => s.url.endsWith('/radarr4k')).id;
  for (const task of ['sync_upcoming', 'sync_grabs']) {
    eq((await call(`/api/tasks/${task}/run`, { method: 'POST' })).status, 202, task);
    const t = await waitForTask(task); eq(t.state, 'ok', `${task}: ${t.error}`);
  }
  const held = () => ['upcoming', 'grabs'].map((t) => Number(sql(`select count(*) from ${t} where service_id = ${id}`)));
  const [upcoming, grabs] = held();
  assert(upcoming > 0 && grabs > 0, `nothing was read from the 4K Radarr to forget (upcoming ${upcoming}, grabs ${grabs})`);
  // Something a pass keeps about this connection beside its rows (a cursor): it belongs to the instance too.
  execFileSync('sqlite3', [process.env.QA_DB, `INSERT OR REPLACE INTO settings(key, value) VALUES ('service:${id}:qa-cursor', '123')`]);
  const cursors = () => Number(sql(`select count(*) from settings where key like 'service:${id}:%'`));
  const kept = cursors();
  assert(kept >= 1, 'no cursor to keep or forget');
  // The same instance however it is written (another name, no trailing slash) keeps all of it.
  const same = await call(`/api/services/${id}`, { method: 'PUT', body: { name: 'Radarr UHD', url: `${ARR}/radarr4k` } });
  eq(same.status, 200, same.text);
  eq(held(), [upcoming, grabs], 'a change that keeps the instance forgot what was read there');
  eq(cursors(), kept, 'the cursors went with a change that kept the instance');
  // Another instance (the other Radarr, with its key): what the first one said is no longer this connection's.
  const moved = await call(`/api/services/${id}`, { method: 'PUT', body: { url: `${ARR}/radarr`, secret: 'qa-radarr-key' } });
  eq(moved.status, 200, moved.text);
  eq(held(), [0, 0], 'rows read from the old instance stayed under the moved connection');
  eq(cursors(), 0, 'the old instance\'s cursors stayed');
  const audit = JSON.parse(sql(`select detail from audit where kind = 'service_changed' and target = '${id}' order by id desc limit 1`));
  eq([audit.moved, audit.reconnected], [true, true], 'the audit does not say it moved');
  assert(!JSON.stringify(audit).includes('qa-radarr'), 'the audit names the key');
  eq((await call(`/api/services/${id}`, { method: 'DELETE' })).status, 200);
});
await check('connections belong to Jellyfin administrators: nobody else reads, tests, adds or removes one', async () => {
  for (const [path, method] of [['/api/services', 'GET'], ['/api/services', 'POST'], ['/api/services/test', 'POST'], ['/api/services/1', 'PUT'], ['/api/services/1', 'DELETE']]) {
    eq((await call(path, { as: 'user', method, body: method === 'GET' ? undefined : {} })).status, 403, `${method} ${path} as a user`);
    eq((await call(path, { as: null, method, body: method === 'GET' ? undefined : {} })).status, 401, `${method} ${path} signed out`);
  }
  eq((await call('/api/services/1', { method: 'DELETE', origin: 'https://evil.example' })).status, 403, 'cross-site delete');
  const me = (await call('/api/auth/me', { as: 'user' })).json.user; eq([me.features.upcoming, me.features.requests, me.features.downloads], [true, true, true]);
});
await check('no secret of any connection is in a backup, in the settings or in the tasks', async () => {
  for (const p of ['/api/settings', '/api/tasks', '/api/auth/me', '/api/status', '/api/services']) { const r = await call(p); for (const secret of SECRETS) assert(!r.text.includes(secret), `${secret} is in ${p}`); }
});
// ---------------------------------------------------------------- upcoming: what Sonarr and Radarr expect
await check('the calendars are read, linked to the library and folded: one entry per episode or release', async () => {
  await call('/api/tasks/sync_upcoming/run', { method: 'POST' });
  for (let i = 0; i < 40; i++) { const t = (await call('/api/tasks')).json.tasks.find((x) => x.id === 'sync_upcoming'); if (t.state !== 'running' && t.finished_at) { eq(t.state, 'ok', t.error); break; } await new Promise((r) => setTimeout(r, 250)); }
  const r = await call('/api/upcoming?days=30'); eq(r.status, 200); hasKeys(r.json, ['days', 'user_id', 'entries']);
  const list = r.json.entries; eq(list.length, 12, 'ten episodes ahead and two film releases');
  assert(!list.some((e) => e.release === 'physical' && e.has_file), 'a disc date for a film that is already here is listed');
  const ahead = (await call('/api/upcoming?days=60')).json.entries;   // the one disc date still to come is 35 days out
  assert(ahead.some((e) => e.release === 'physical' && !e.has_file), 'a disc date for a film that is not here yet is missing');
  assert(!ahead.some((e) => e.release === 'physical' && e.has_file), 'a disc date for a film already on disk is listed further out');
  eq(list.map((e) => e.day).join(), [...list.map((e) => e.day)].sort().join(), 'not in order of day');
  for (const e of list) hasKeys(e, ['kind', 'release', 'day', 'at', 'title', 'has_file', 'item_id', 'poster', 'you_follow', 'followers', 'follower_names'], 'entry');
  const low = list.find((e) => e.series_title === 'Low Orbit'); assert(low.item_id && low.poster.item_id === low.item_id && low.you_follow && low.follower_names.includes('alex'), JSON.stringify(low));
  eq(low.item_id, sql("select id from items where type = 'Series' and name = 'Low Orbit'"), 'the show it is linked to, by the id finstats keeps');
  const fresh = list.find((e) => e.series_title === 'Paper Lanterns'); eq([fresh.item_id, fresh.followers, fresh.you_follow], [null, 0, false]); hasKeys(fresh.poster, ['service_id', 'media_id']);
  assert(list.filter((e) => e.title === 'Northern Static').length === 1, 'a film that is in two Radarrs must not double');
  assert(!list.some((e) => e.title === 'Apogee'), 'an episode that aired three days ago is not upcoming');
  const film = list.find((e) => e.kind === 'movie'); eq([film.at, film.you_follow, /^\d{4}-\d\d-\d\d$/.test(film.day)], [null, false, true]);
  assert((await call('/api/upcoming?days=7')).json.entries.length < list.length, 'the window does nothing');
  const mine = (await call('/api/upcoming?days=30&mine=true')).json.entries; assert(mine.length > 0 && mine.every((e) => e.you_follow), 'mine=true');
});
await check('a plain user gets the calendar and what they follow, never who else does, and cannot ask about anyone', async () => {
  const r = await call(`/api/upcoming?days=30&user_id=${process.env.ADMIN_ID}`, { as: 'user' }); eq(r.status, 200); eq(r.json.user_id, process.env.USER_ID, 'asked about someone else and got them');
  const old = await call(`/api/upcoming?days=30&user_id=${bare(ADMIN)}`, { as: 'user' }); eq([old.status, old.json.user_id, old.json.entries.length], [200, USER, r.json.entries.length], 'asked about someone else by the id Jellyfin knows them by');
  eq((await ok(`/api/upcoming?days=30&user_id=${bare(USER)}`)).user_id, USER, 'the administrator asking about them by that id is answered about them');
  assert(r.json.entries.length > 0, 'the calendar is empty, so nothing below looks at anything');
  for (const e of r.json.entries) assert(!('followers' in e) && !('follower_names' in e), 'a follower count for a plain user');
  for (const name of ['alex', 'jonas', 'maria', 'priya', 'leo']) assert(!r.text.includes(`"${name}"`), `${name} is named`);
  eq((await call('/api/upcoming', { as: null })).status, 401);
});
await check('a show’s page says what is next, without a word about people', async () => {
  const { execFileSync } = await import('node:child_process');
  const show = execFileSync('sqlite3', [process.env.QA_DB, "SELECT id FROM items WHERE type = 'Series' AND name = 'Harbour Street'"]).toString().trim();
  const it = (await call(`/api/items/${show}?days=0`, { as: 'user' })).json.item; assert(Array.isArray(it.upcoming) && it.upcoming.length === 3, JSON.stringify(it.upcoming));
  assert(it.upcoming.every((e) => !('you_follow' in e) && !('followers' in e)), 'people on a title page');
});
await check('the poster proxy serves what is on the calendar and nothing else', async () => {
  const fresh = (await call('/api/upcoming?days=30')).json.entries.find((e) => e.poster.service_id);
  const ok = await call(`/api/img/arr/${fresh.poster.service_id}/${fresh.poster.media_id}?w=160`, { as: 'user', raw: true }); eq(ok.status, 200); assert(ok.headers.get('content-type').startsWith('image/'), 'not an image');
  for (const bad of [`/api/img/arr/${fresh.poster.service_id}/99999`, '/api/img/arr/3/15', '/api/img/arr/9999/1', `/api/img/arr/${fresh.poster.service_id}/-1`, '/api/img/arr/1/..%2F..%2Fsystem%2Fstatus'])
    assert([400, 404].includes((await call(bad)).status), bad);
  eq((await call(`/api/img/arr/${fresh.poster.service_id}/${fresh.poster.media_id}`, { as: null })).status, 401);
  const seen = await (await fetch(`${ARR}/__seen`)).json(); assert(!seen.some((q) => /mediacover\/(99999|-1)/.test(q.path)), 'an unlisted poster was asked for upstream');
  for (const p of ['/api/upcoming?days=-1', '/api/upcoming?days=999999', "/api/upcoming?user_id=' OR 1=1--", '/api/upcoming?mine=maybe']) assert((await call(p)).status < 500, p);
  const t = await call('/api/upcoming?days=90'); assert(t.ms < 150, `${t.ms.toFixed(0)} ms`);
});
// ---------------------------------------------------------------- requests: who asked, and was it watched?
await check('requests are read from Seerr, tied to Jellyfin users and to the library, and counted once per wish', async () => {
  await call('/api/tasks/sync_requests/run', { method: 'POST' });
  for (let i = 0; i < 60; i++) { const t = (await call('/api/tasks')).json.tasks.find((x) => x.id === 'sync_requests'); if (t.state !== 'running' && t.finished_at) { eq(t.state, 'ok', t.error); break; } await new Promise((r) => setTimeout(r, 250)); }
  const r = await call('/api/requests?per_page=100'); eq(r.status, 200); eq(r.json.total, 10);
  const by = (title, is4k = false) => r.json.rows.find((x) => x.title === title && x.is_4k === is4k);
  hasKeys(by('Low Orbit'), ['id', 'media_type', 'title', 'seasons', 'state', 'requested_at', 'available_at', 'arrived_after_s', 'user_id', 'user_name', 'poster', 'watched', 'watched_by_anyone'], 'request');
  eq([by('Low Orbit').user_name, by('Low Orbit').state, by('Low Orbit').watched], ['jonas', 'available', true], 'linked by jellyfinUserId, and he watches it');
  assert(by('Low Orbit').item_id && by('Low Orbit').poster.item_id, 'not linked to the library');
  // Seerr names him as Jellyfin does; finstats keeps and answers him, and the show, as it keeps everybody and everything.
  const [jonasId, lowOrbitId] = [sql("select id from users where name = 'jonas'"), sql("select id from items where type = 'Series' and name = 'Low Orbit'")];
  eq([by('Low Orbit').user_id, by('Low Orbit').item_id, by('Low Orbit').poster.item_id], [jonasId, lowOrbitId, lowOrbitId], 'who asked and for what, by the ids finstats keeps');
  eq(sql("select group_concat(distinct jellyfin_user_id || ' ' || user_id) from requests where title = 'Low Orbit'"), `${jonasId} ${jonasId}`, 'the id Seerr gave for him is kept with its server');
  eq(sql("select count(*) from requests where (jellyfin_user_id is not null and jellyfin_user_id not glob '1:?*') or (jellyfin_media_id is not null and jellyfin_media_id not glob '1:?*')"), '0', 'an id from Seerr kept without its server');
  eq(by('The Cartographer').state, 'pending'); eq(by('Northern Static').state, 'processing');
  eq(by('Salt and Iron').user_id, null, 'a Seerr-only account belongs to no Jellyfin user'); eq(by('Salt and Iron').state, 'declined');
  eq(by('The Quiet Division').title, 'The Quiet Division', 'a title only Seerr knows is looked up there');
  // A title Radarr or Sonarr has gets their artwork, even when it is in no library and on no calendar.
  const art = by('Paper Lanterns'); hasKeys(art.poster, ['service_id', 'media_id'], 'Sonarr has this show, so it has its poster');
  eq((await call(`/api/img/arr/${art.poster.service_id}/${art.poster.media_id}?w=96`, { raw: true })).status, 200, 'no artwork for a requested show Sonarr knows');
  assert(by('Open Water Club', true) && by('Open Water Club', false), 'the 4K request is its own row');
  const s = (await call('/api/requests/summary')).json;
  eq([s.totals.requests, s.totals.titles], [10, 9], 'HD and 4K of one film are one wish');
  assert(s.totals.arrived === 4 && s.totals.open === 4, JSON.stringify(s.totals));
  assert(s.median_arrive_s > 0 && s.trend.length > 0 && s.people.length === 5, JSON.stringify([s.median_arrive_s, s.trend, s.people.length]));
  const nameOf = s.never_played.map((x) => `${x.title}${x.media_type}`);
  eq(new Set(nameOf).size, nameOf.length, 'the same title is listed twice: HD and 4K are one wish');
  assert(s.never_played.every((x) => x.state === 'available' && !x.watched), 'something watched or not here is listed as never played');
  assert(s.people[0].requests >= s.people[1].requests, 'people are not ordered');
});
await check('a status that changes without the request changing is still picked up, and a deleted request is kept', async () => {
  const open = (await call('/api/requests?status=open&per_page=100')).json.rows;
  const waiting = open.find((x) => x.title === 'Northern Static');
  await fetch(`${ARR}/__arrive?id=${waiting.id.split(':')[1]}`);          // the media becomes available; the request itself does not change
  await fetch(`${ARR}/__delete?id=${open.find((x) => x.title === 'The Cartographer').id.split(':')[1]}`);
  // A request that is gone is only noticed by the whole listing finstats does once a day: let a day pass.
  const { execFileSync } = await import('node:child_process');
  execFileSync('sqlite3', [process.env.QA_DB, "DELETE FROM settings WHERE key LIKE 'service:%:requests_full_at'"]);
  await call('/api/tasks/sync_requests/run', { method: 'POST' });
  for (let i = 0; i < 60; i++) { const t = (await call('/api/tasks')).json.tasks.find((x) => x.id === 'sync_requests'); if (t.state !== 'running' && t.finished_at) break; await new Promise((r) => setTimeout(r, 250)); }
  const rows = (await call('/api/requests?per_page=100')).json.rows;
  eq(rows.find((x) => x.title === 'Northern Static').state, 'available', 'a media status change was missed');
  eq(rows.length, 10, 'a request that Seerr no longer has must not vanish from the history');
  const gone = rows.find((x) => x.title === 'The Cartographer'); eq(gone.state, 'removed', 'a request Seerr no longer has is not marked');
  eq((await call('/api/requests?status=open&per_page=100')).json.rows.filter((x) => x.title === 'The Cartographer').length, 0, 'it is still counted as open');
});
await check('a title that arrives without its request changing is still found, by the re-read of what is open', async () => {
  // 1.4.1: the request listing is only read when something changed, so this can only come from the open re-read.
  execFileSync('sqlite3', [process.env.QA_DB, "DELETE FROM settings WHERE key LIKE 'service:%:requests_open_at'"]);
  const waiting = (await call('/api/requests?status=open&per_page=100')).json.rows.find((x) => x.title === 'Paper Lanterns');
  await fetch(`${ARR}/__arrive?id=${waiting.id.split(':')[1]}`);
  await call('/api/tasks/sync_requests/run', { method: 'POST' });
  await waitForTask('sync_requests');
  const seen = (await (await fetch(`${ARR}/__seen`)).json()).filter((q) => q.path === '/seerr/api/v1/request');
  assert(!seen.at(-1).query.includes('filter=all'), 'a listing of everything was read for a media status change');
  eq((await call('/api/requests?per_page=100')).json.rows.find((x) => x.title === 'Paper Lanterns').state, 'available', 'a media status change was missed');
});
await check('a pass with nothing to read asks Seerr for one row and stops', async () => {
  const mark = (await (await fetch(`${ARR}/__seen`)).json()).length;
  await call('/api/tasks/sync_requests/run', { method: 'POST' });
  const t = await waitForTask('sync_requests'); eq(t.state, 'ok', t.error); eq(t.message, 'Nothing new', 'a quiet pass says something else');
  const asked = (await (await fetch(`${ARR}/__seen`)).json()).slice(mark).filter((q) => q.path.startsWith('/seerr/api/v1/request'));
  eq(asked.length, 1, `a quiet pass asked Seerr ${asked.length} times: ${asked.map((q) => q.path + q.query).join(' ')}`);
  assert(/[?&]take=1(&|$)/.test(asked[0].query), `the probe asked for ${asked[0].query}`);
});
await check('every read asks for a compressed answer, and what comes back is unpacked', async () => {
  // 1.4.2. The mocks answer br (services) and gzip (Jellyfin) whenever they are asked, so every check that read
  // anything above has already proved the unpacking; this one proves finstats still asks.
  const seen = (await (await fetch(`${ARR}/__seen`)).json()).filter((q) => /^\/(seerr|sonarr|radarr)\/api\//.test(q.path));
  assert(seen.length > 10, `only ${seen.length} reads to check`);
  const plain = seen.find((q) => !/\bbr\b|gzip/.test(q.enc));
  assert(!plain, `a read asked for no compression: ${JSON.stringify(plain)}`);
});
await check('requests are pinned to the caller: a plain user sees only their own, and nothing about anyone else', async () => {
  const r = await call(`/api/requests?per_page=100&user_id=${process.env.ADMIN_ID}`, { as: 'user' }); eq(r.status, 200); eq(r.json.total, 0, 'sam asked for nothing, yet sees rows');
  // …by either id of the administrator, who has asked for things: the same two questions from somebody who may see them find some.
  for (const who of [ADMIN, bare(ADMIN)]) {
    eq((await ok(`/api/requests?per_page=100&user_id=${who}`, { as: 'user' })).total, 0, `asked about ${who}`);
    const theirs = await ok(`/api/requests?per_page=100&user_id=${who}`);
    assert(theirs.total > 0 && theirs.rows.every((x) => x.user_id === ADMIN), `the administrator has no requests when asked as ${who}, so the refusal above hides nothing`);
  }
  const s = await call('/api/requests/summary', { as: 'user' }); eq(s.status, 200);
  assert(!('people' in s.json), 'a plain user is told who asks for what');
  for (const name of ['alex', 'jonas', 'maria', 'leo', 'guest', 'Low Orbit', 'watched_by_anyone']) { assert(!r.text.includes(name), `${name} in the list`); assert(!s.text.includes(name), `${name} in the summary`); }
  eq((await call('/api/requests', { as: null })).status, 401);
  for (const p of ['/api/requests?sort=r.title;DROP', '/api/requests?page=-5&per_page=99999', "/api/requests?q=%' OR 1=1--", '/api/requests?status=nonsense', '/api/requests/summary?days=-3'])
    assert((await call(p)).status < 500, p);
  const t = await call('/api/requests?per_page=100'); assert(t.ms < 300, `${t.ms.toFixed(0)} ms`);
});
await check('a title says who asked for it, to them and to those who may see everyone', async () => {
  const { execFileSync } = await import('node:child_process');
  const id = execFileSync('sqlite3', [process.env.QA_DB, "SELECT id FROM items WHERE type = 'Series' AND name = 'Low Orbit'"]).toString().trim();
  const admin = (await call(`/api/items/${id}?days=0`)).json.item;
  eq([admin.request.user_name, admin.request.state, admin.request.watched], ['jonas', 'available', true]);
  const user = (await call(`/api/items/${id}?days=0`, { as: 'user' })).json.item;
  assert(!('request' in user), 'somebody else’s request is on the title page for everyone');
});
// ---------------------------------------------------------------- downloads: live, and only for those who may see them
await check('the Sonarr and Radarr queues are one list, with a speed worked out between readings', async () => {
  let d = null;
  for (let i = 0; i < 20; i++) { d = (await call('/api/downloads?live=1')).json; if (d.rows.length) break; await new Promise((r) => setTimeout(r, 500)); }
  hasKeys(d, ['rows', 'totals', 'at', 'sources', 'problems']); eq(d.problems, [], 'a service did not answer'); eq(d.sources, 2);
  eq(d.rows.length, 5, d.rows.map((r) => r.title).join());
  const by = (t) => d.rows.find((r) => r.title === t);
  const pack = by('Low Orbit'); eq(pack.sub, 'Season 3 · 3 episodes', 'a season pack is one row');
  assert(pack.client === 'qBittorrent' && pack.release.startsWith('Low.Orbit') && pack.protocol === 'torrent', JSON.stringify(pack));
  assert(Math.abs(pack.progress - 0.6667) < 0.01, `progress ${pack.progress}`);
  const usenet = by('Northern Static'); eq([usenet.state, usenet.progress, usenet.client, usenet.protocol], ['importing', 1, 'SABnzbd', 'usenet']);
  eq(usenet.error, 'One file was not imported');
  eq(by('The Cartographer').state, 'stalled', 'Sonarr says warning and the tracked status agrees');
  eq(d.rows[0].state, 'importing', 'what needs attention is not on top');
  eq([d.totals.downloading, d.totals.importing, d.totals.queued], [3, 1, 1]);
  // Radarr has the artwork of a film nobody requested and no calendar lists; that is what the poster proxy is for.
  const old_film = by('The Long Rain'); hasKeys(old_film.poster, ['service_id', 'media_id'], 'poster of a queue-only title');
  const art = await call(`/api/img/arr/${old_film.poster.service_id}/${old_film.poster.media_id}?w=96`, { raw: true });
  eq(art.status, 200, 'no artwork for something that is downloading right now'); assert(art.headers.get('content-type').startsWith('image/'));
  eq(by('Northern Static').requested_by.user_name, 'maria', 'whose wish it is');            // still hers, though Seerr has marked it available
  eq(by('Harbour Street').requested_by, null, 'nobody asked for this one');
  const t = await call('/api/downloads'); assert(t.ms < 50, `${t.ms.toFixed(0)} ms from memory`);
});
await check('a person without see_downloads sees no queue, only how far their own request has got', async () => {
  eq((await call('/api/downloads', { as: 'user' })).status, 403);
  eq((await call('/api/downloads', { as: null })).status, 401);
  // The queue's artwork is part of the queue: not a way around the permission.
  const queued = (await call('/api/downloads')).json.rows.find((r) => r.title === 'The Long Rain');
  eq((await call(`/api/img/arr/${queued.poster.service_id}/${queued.poster.media_id}`, { as: 'user' })).status, 404);
  // Give sam the permission and it opens; take it away again.
  eq((await call(`/api/permissions/users/${process.env.USER_ID}`, { method: 'PUT', body: { permissions: ['sign_in', 'see_downloads'] } })).status, 200);
  const open = await call('/api/downloads', { as: 'user' }); eq(open.status, 200); assert(open.json.rows.length > 0);
  eq((await call(`/api/permissions/users/${process.env.USER_ID}`, { method: 'PUT', body: { permissions: ['sign_in'] } })).status, 200);
  eq((await call('/api/downloads', { as: 'user' })).status, 403);
  // Their own request still says how far along it is, and nothing more.
  const mine = (await call('/api/requests?per_page=100')).json.rows.find((r) => r.download);
  assert(mine, 'no request carries its progress');
  eq(Object.keys(mine.download).sort(), ['eta_s', 'progress', 'state'], 'more than the progress leaked into a request row');
  const perms = (await call('/api/permissions')).json.available.map((p) => p.key);
  assert(perms.includes('see_downloads'), perms.join());
});
await check('the download history is read once and counted by day, indexer, quality and client', async () => {
  await call('/api/tasks/sync_grabs/run', { method: 'POST' });
  for (let i = 0; i < 60; i++) { const t = (await call('/api/tasks')).json.tasks.find((x) => x.id === 'sync_grabs'); if (t.state !== 'running' && t.finished_at) { eq(t.state, 'ok', t.error); break; } await new Promise((r) => setTimeout(r, 250)); }
  const d = (await call('/api/downloads/history?days=90')).json;
  hasKeys(d, ['days', 'totals', 'daily', 'indexers', 'quality', 'clients', 'protocols', 'failures']);
  assert(d.totals.imported > 100 && d.totals.failed > 0 && d.totals.size_bytes > 0, JSON.stringify(d.totals));
  eq(d.daily.length, 90, 'the days are not gap-free');
  eq(d.daily.map((x) => x.day).join(), [...d.daily.map((x) => x.day)].sort().join(), 'days out of order');
  eq(d.indexers.map((x) => x.name).sort().join(), 'Northern Tracker,Open Index,The Usenet Barn');
  assert(d.indexers.every((x) => x.count > 0 && x.size_bytes > 0) && d.quality.length === 4 && d.clients.length === 2, JSON.stringify([d.quality, d.clients]));
  assert(d.failures.length > 0 && d.failures.every((f) => f.source), 'no failures listed');
  assert(!JSON.stringify(d).includes('a rename'), 'a rename is not an arrival');
  // Reading again changes nothing, and the short window is a subset of the long one.
  await call('/api/tasks/sync_grabs/run', { method: 'POST' }); await new Promise((r) => setTimeout(r, 1500));
  const again = (await call('/api/downloads/history?days=90')).json; eq(again.totals, d.totals, 'reading twice counted twice');
  assert((await call('/api/downloads/history?days=7')).json.totals.imported < d.totals.imported);
  eq((await call('/api/downloads/history', { as: 'user' })).status, 403);
  for (const p of ['/api/downloads/history?days=0', '/api/downloads/history?days=99999', '/api/downloads/history?days=abc']) assert((await call(p)).status < 500, p);
});
section('notifications');
const SINK = process.env.SINK_BASE || 'http://127.0.0.1:8194';
// The pretend mail server sits on the next port along, in the same process.
const MAIL_HOST = `127.0.0.1:${Number(new URL(SINK).port) + 1}`;
const sink = {
  async seen() { return (await (await fetch(`${SINK}/qa/seen`)).json()).seen; },
  async clear() { await fetch(`${SINK}/qa/seen`, { method: 'DELETE' }); },
  /** Wait until something matching arrives (or give up), so a check never depends on how fast the loop wakes. */
  async wait(match, ms = 6000) {
    const end = Date.now() + ms;
    for (;;) {
      const hit = (await this.seen()).filter(match);
      if (hit.length) return hit;
      if (Date.now() > end) return [];
      await new Promise((r) => setTimeout(r, 150));
    }
  },
};
const writeSql = (q) => execFileSync('sqlite3', [process.env.QA_DB, q], { encoding: 'utf8' }).trim();
const madeTargets = [];
const addTarget = async ({ as, ...body }) => {
  const r = await call('/api/notifications/targets', { method: 'POST', body, ...(as ? { as } : {}) });
  if (r.status === 200) madeTargets.push([r.json.target.id, as || 'admin']);
  return r;
};

await check('finstats sends nothing until a destination exists, and a test proves the whole path', async () => {
  const before = await ok('/api/notifications');
  hasKeys(before, ['targets', 'catalogue', 'public_url', 'can_add_server', 'max_own']);
  hasKeys(before.catalogue, ['events', 'channels', 'severities', 'groups']);
  eq(before.targets.length, 0, 'a fresh install has no destination, so nothing can be sent anywhere');
  eq((await sink.seen()).length, 0, 'the sink was contacted although nothing is connected');

  const made = await addTarget({ scope: 'server', kind: 'webhook', name: 'QA sink', url: `${SINK}/hook`, secret: 'qa-hook-token',
    events: ['failed_sign_ins', 'new_items'] });
  eq(made.status, 200, made.text);
  const t = made.json.target;
  eq([t.scope, t.kind, t.has_secret, t.with_addresses], ['server', 'webhook', true, false]);
  assert(!JSON.stringify(made.json).includes('qa-hook-token') && !JSON.stringify(made.json).includes('/hook'),
    'the address or the token came back to the browser');

  eq((await call(`/api/notifications/targets/${t.id}/test`, { method: 'POST' })).json.ok, true);
  const [msg] = await sink.wait((m) => m.body && m.body.event === 'test');
  assert(msg, 'no test message arrived');
  eq(msg.auth, 'Bearer qa-hook-token', 'the token travels in a header');
  hasKeys(msg.body, ['event', 'severity', 'at', 'title', 'body', 'link', 'user', 'fields', 'source'], 'webhook body');
  assert(msg.body.source.startsWith('finstats/'), msg.body.source);
});

await check('a burst of failed sign-ins reaches a destination, without the address it came from', async () => {
  await sink.clear();
  // Two destinations, alike but for the one switch: what each is sent is the whole point of it.
  const withAddr = await addTarget({ scope: 'server', kind: 'webhook', name: 'QA sink (addresses)', url: `${SINK}/hook-addr`,
    events: ['failed_sign_ins'], with_addresses: true });
  eq(withAddr.status, 200, withAddr.text);
  // Dated now, not backdated: a destination is never told about something that happened before it existed,
  // which the next check is about.
  const now = Math.floor(Date.now() / 1000);
  const rows = Array.from({ length: 6 }, (_, i) => `(${900100 + i}, ${now}, 'Failed login attempt', 'AuthenticationFailed', '${process.env.USER_ID}', '198.51.100.77')`).join(',');
  writeSql(`INSERT OR REPLACE INTO server_events(id, date, name, type, user_id, remote_ip) VALUES ${rows};`);
  eq((await call('/api/tasks/sync_events/run', { method: 'POST' })).status, 202);
  await waitForTask('sync_events');

  const plain = await sink.wait((m) => m.path === '/hook' && m.body.event === 'failed_sign_ins');
  const addr = await sink.wait((m) => m.path === '/hook-addr' && m.body.event === 'failed_sign_ins');
  assert(plain.length === 1, `${plain.length} messages to the plain destination`);
  assert(addr.length === 1, `${addr.length} messages to the one that asked for addresses`);
  assert(!JSON.stringify(plain[0].body).includes('198.51.100.77'), 'an address reached a destination that did not ask for one');
  assert(JSON.stringify(addr[0].body).includes('198.51.100.77'), 'the destination that asked for addresses did not get one');
  eq(plain[0].body.severity, 'warn');
  assert(/failed sign-ins/i.test(plain[0].body.title), plain[0].body.title);

  // Reading the log again finds the same burst and says nothing twice.
  await sink.clear();
  eq((await call('/api/tasks/sync_events/run', { method: 'POST' })).status, 202);
  await waitForTask('sync_events');
  await new Promise((r) => setTimeout(r, 800));
  eq((await sink.seen()).filter((m) => m.body && m.body.event === 'failed_sign_ins').length, 0, 'the same burst was announced twice');
});

await check('a destination is told nothing that happened before it existed', async () => {
  await sink.clear();
  const fresh = await addTarget({ scope: 'server', kind: 'webhook', name: 'QA latecomer', url: `${SINK}/hook-late`, events: ['failed_sign_ins', 'new_items', 'travel', 'new_country'] });
  eq(fresh.status, 200, fresh.text);
  await new Promise((r) => setTimeout(r, 1000));
  eq((await sink.seen()).filter((m) => m.path === '/hook-late').length, 0, 'adding a destination replayed history at it');
  // …and the history says why nothing went to it.
  const h = await ok('/api/notifications/history?limit=10');
  hasKeys(h, ['events']);
  assert(h.events.every((e) => e.deliveries.every((d) => d.target_id !== fresh.json.target.id)), 'an older event was queued for a new destination');
});

await check('a destination that refuses is retried and says why, and one that is deleted takes its queue with it', async () => {
  await sink.clear();
  const bad = await addTarget({ scope: 'server', kind: 'webhook', name: 'QA refuser', url: `${SINK}/refuse`, events: ['failed_sign_ins'] });
  eq(bad.status, 200, bad.text);
  const r = await call(`/api/notifications/targets/${bad.json.target.id}/test`, { method: 'POST' });
  eq(r.json.ok, false, 'a destination that answers 401 was reported as fine');
  assert(/refused|401/i.test(r.json.error), r.json.error);
  const list = (await ok('/api/notifications')).targets.find((x) => x.id === bad.json.target.id);
  assert(list.last_error, 'the destination does not say what went wrong');
  eq((await call(`/api/notifications/targets/${bad.json.target.id}`, { method: 'DELETE' })).status, 200);
  eq((await ok('/api/notifications')).targets.some((x) => x.id === bad.json.target.id), false);
});

await check('a person may have a destination of their own, pointing outside, and only with the permission', async () => {
  eq((await call('/api/notifications', { as: 'user' })).status, 403, 'without the permission there is nothing to see');
  eq((await call('/api/notifications/targets', { as: 'user', method: 'POST', body: { kind: 'ntfy', url: 'https://ntfy.sh', topic: 'x' } })).status, 403);
  eq((await call(`/api/permissions/users/${process.env.USER_ID}`, { method: 'PUT', body: { permissions: ['sign_in', 'notify'] } })).status, 200);
  const mine = await ok('/api/notifications', { as: 'user' });
  eq([mine.targets.length, mine.can_add_server], [0, false], 'somebody else\'s destinations are not theirs to see');
  // Their own may not be aimed at something inside the network.
  const inside = await call('/api/notifications/targets', { as: 'user', method: 'POST', body: { kind: 'webhook', name: 'Mine', url: `${SINK}/hook` } });
  eq(inside.status, 400, inside.text);
  assert(/this network|public/i.test(inside.json.error), inside.json.error);
  // An administrator's may: that is the difference between the two.
  const ours = await addTarget({ scope: 'server', kind: 'gotify', name: 'QA gotify', url: SINK, secret: 'qa-gotify-token', events: ['new_items'] });
  eq(ours.status, 200, ours.text);
  eq((await call(`/api/notifications/targets/${ours.json.target.id}/test`, { method: 'POST' })).json.ok, true);
  const [g] = await sink.wait((m) => m.path === '/message');
  assert(g, 'Gotify was not posted to /message');
  eq(g.gotify, 'qa-gotify-token', 'the application token travels in X-Gotify-Key');
  hasKeys(g.body, ['title', 'message', 'priority', 'extras'], 'Gotify body');
  // …and somebody else's destination is not theirs to touch.
  eq((await call(`/api/notifications/targets/${ours.json.target.id}`, { as: 'user', method: 'DELETE' })).status, 403);
  eq((await call(`/api/notifications/targets/${ours.json.target.id}`, { as: 'user', method: 'PUT', body: { name: 'mine now' } })).status, 403);
  eq((await call(`/api/permissions/users/${process.env.USER_ID}`, { method: 'PUT', body: { permissions: ['sign_in'] } })).status, 200);
});

await check('a personal destination cannot be aimed at this machine, however the address is spelled', async () => {
  // `must_be_public` is the whole guard, and it is only as good as `is_local_ip`. 0.0.0.0 and :: are
  // the ones that look public and are not: connect() to either reaches this machine, so a webhook
  // spelled that way would hand a user without `manage` a read of anything on the loopback interface.
  const sink = new URL(SINK);
  eq((await call(`/api/permissions/users/${process.env.USER_ID}`, { method: 'PUT', body: { permissions: ['sign_in', 'notify'] } })).status, 200);
  try {
    const inside = [`http://0.0.0.0:${sink.port}/hook`, `http://[::]:${sink.port}/hook`, `http://[0:0:0:0:0:0:0:0]:${sink.port}/hook`,
      `http://0.1.2.3:${sink.port}/hook`, `http://127.0.0.1:${sink.port}/hook`, `http://127.1:${sink.port}/hook`,
      `http://2130706433:${sink.port}/hook`, `http://[::ffff:127.0.0.1]:${sink.port}/hook`, `http://localhost:${sink.port}/hook`,
      'http://169.254.169.254/latest/meta-data/', 'http://192.168.1.10/hook', 'http://10.0.0.1/hook', 'http://172.16.0.1/hook',
      'http://100.64.0.1/hook', 'http://[fd00::1]/hook', 'http://[::1]/hook'];
    const accepted = [];
    for (const url of inside) {
      const r = await call('/api/notifications/targets', { as: 'user', method: 'POST', body: { kind: 'webhook', name: 'QA inside', url } });
      if (r.status === 200) { madeTargets.push([r.json.target.id, 'user']); accepted.push(url); continue; }
      if (r.status !== 400) accepted.push(`${url} → ${r.status}`);
    }
    assert(!accepted.length, `a destination on this network was accepted:\n${accepted.join('\n')}`);
    eq((await ok('/api/notifications', { as: 'user' })).targets.length, 0, 'one of them was saved anyway');
  } finally {
    await call(`/api/permissions/users/${process.env.USER_ID}`, { method: 'PUT', body: { permissions: ['sign_in'] } });
  }
});

await check('hostile and half-finished destinations are refused, and every one is listed as outbound', async () => {
  const refused = [
    [{ kind: 'webhook', url: 'ftp://example.com/x' }, 'a scheme that is not http'],
    [{ kind: 'webhook', url: 'https://user:pass@example.com/x' }, 'credentials in the address'],
    [{ kind: 'discord', url: `${SINK}/hook` }, 'not a Discord webhook'],
    [{ kind: 'ntfy', url: SINK }, 'ntfy without a topic'],
    [{ kind: 'gotify', url: SINK }, 'Gotify without its token'],
    [{ kind: 'webhook', url: `${SINK}/hook`, events: ['not_a_thing'] }, 'an event that does not exist'],
    [{ kind: 'webhook', url: `${SINK}/hook`, min_severity: 'shouting' }, 'a severity that does not exist'],
    [{ kind: 'nonsense', url: `${SINK}/hook` }, 'a kind that does not exist'],
    // The kinds added in 1.7: each one's address, and the field beside it, written the way its own service writes it.
    [{ kind: 'slack', url: `${SINK}/services/T0/B0/tok` }, 'a Slack webhook somewhere that is not Slack'],
    [{ kind: 'slack', url: 'https://hooks.slack.com/services/T0' }, 'half a Slack webhook'],
    [{ kind: 'telegram', url: 'https://telegram.example.com', secret: '123:abc', topic: '-100123' }, 'a bot token for somebody else\'s server'],
    [{ kind: 'telegram', topic: '-100123' }, 'Telegram without its bot token'],
    [{ kind: 'telegram', secret: '123:abc', topic: 'my chat' }, 'a chat id that is not one'],
    [{ kind: 'pushover', secret: 'a'.repeat(30), topic: 'not a key' }, 'a Pushover user key that is not one'],
    [{ kind: 'pushbullet', topic: 'x' }, 'Pushbullet without its access token'],
    [{ kind: 'email', url: `https://${MAIL_HOST}`, topic: 'qa@example.com', options: { from: 'finstats@example.com' } }, 'a mail server reached over https'],
    [{ kind: 'email', url: `smtp://${MAIL_HOST}`, topic: 'qa@example.com' }, 'a letter with nobody to send it as'],
    [{ kind: 'email', url: `smtp://${MAIL_HOST}`, topic: 'qa at example.com', options: { from: 'finstats@example.com' } }, 'a mailbox that is not one'],
  ];
  for (const [body, why] of refused) {
    const r = await call('/api/notifications/targets', { method: 'POST', body: { scope: 'server', name: 'QA bad', ...body } });
    eq(r.status, 400, `${why} was accepted: ${r.text.slice(0, 120)}`);
  }
  // A Discord webhook that is only half a webhook is refused as well.
  eq((await call('/api/notifications/targets', { method: 'POST', body: { scope: 'server', kind: 'discord', url: 'https://discord.com/api/webhooks/123' } })).status, 400);
  const out = await ok('/api/outbound');
  const rows = out.destinations.filter((d) => d.id.startsWith('notify:'));
  const targets = (await ok('/api/notifications')).targets;
  eq(rows.length, targets.length, 'a destination finstats can send to is missing from Outbound connections');
  assert(rows.every((d) => d.hosts.length && !d.hosts[0].includes('/')), JSON.stringify(rows.map((d) => d.hosts)));
  assert(!JSON.stringify(out).includes('qa-hook-token'), 'a token reached the outbound list');
});

await check('every kind of destination says what it needs, and a letter goes out encrypted', async () => {
  const cat = (await ok('/api/notifications')).catalogue;
  eq(cat.channels.length, 9, 'nine kinds of destination');
  for (const c of cat.channels) {
    hasKeys(c, ['key', 'label', 'what', 'example', 'fixed_url', 'needs_topic', 'topic_label', 'topic_help', 'topic_example',
      'secret_label', 'secret_required', 'extras'], `channel ${c.key}`);
    assert(!!c.fixed_url === !c.example, `${c.key}: a fixed address and an example are the same question asked twice`);
    assert(c.needs_topic === !!c.topic_label, `${c.key}: needs_topic and topic_label disagree`);
    assert(!c.secret_required || c.secret_label, `${c.key}: a token that is required is never asked for`);
  }
  const mail = cat.channels.find((c) => c.key === 'email');
  eq(mail.extras.map((e) => e.key).join(','), 'from,username');

  // The whole path, as a real mailbox would see it: STARTTLS, then AUTH, then one letter.
  await sink.clear();
  const made = await addTarget({ scope: 'server', kind: 'email', name: 'QA mail', url: `smtp://${MAIL_HOST}`,
    topic: 'qa-inbox@example.com', secret: 'qa-mail-password', accept_invalid_certs: true,
    options: { from: 'finstats@example.com', username: 'finstats' }, events: ['new_items'] });
  eq(made.status, 200, made.text);
  eq(made.json.target.shown, `qa-inbox@example.com via ${MAIL_HOST}`);
  assert(!JSON.stringify(made.json).includes('qa-mail-password'), 'the mail password came back to the browser');

  const test = await call(`/api/notifications/targets/${made.json.target.id}/test`, { method: 'POST' });
  eq(test.json.ok, true, test.text);
  const [letter] = await sink.wait((m) => m.path === 'smtp');
  assert(letter, 'no letter arrived at the mail server');
  eq(letter.encrypted, true, 'the letter was sent before the connection was encrypted');
  assert(letter.auth, 'the letter went out without signing in');
  eq(letter.envelope.to.join(','), '<qa-inbox@example.com>');
  assert(/finstats@example.com/.test(letter.envelope.from), letter.envelope.from);
  assert(/FinStats is connected/.test(letter.subject || ''), `subject was ${letter.subject}`);
  assert(/finstats/.test(letter.from || ''), `From was ${letter.from}`);

  // TLS from the first byte (smtps://) takes the same path to the same mailbox.
  await sink.clear();
  const wrapped = await addTarget({ scope: 'server', kind: 'email', name: 'QA mail (smtps)', url: `smtps://${MAIL_HOST}`,
    topic: 'qa-inbox@example.com', secret: 'qa-mail-password', accept_invalid_certs: true,
    options: { from: 'finstats@example.com', username: 'finstats' }, events: ['new_items'] });
  eq(wrapped.status, 200, wrapped.text);
  const wrappedTest = await call(`/api/notifications/targets/${wrapped.json.target.id}/test`, { method: 'POST' });
  eq(wrappedTest.json.ok, true, wrappedTest.text);
  const [sealed] = await sink.wait((m) => m.path === 'smtp');
  assert(sealed && sealed.encrypted && sealed.auth, 'no letter arrived over smtps://, encrypted and signed in');

  // The same server, without the switch for its own certificate: refused, and never fallen back to plain.
  const strict = await addTarget({ scope: 'server', kind: 'email', name: 'QA mail (strict)', url: `smtp://${MAIL_HOST}`,
    topic: 'qa-inbox@example.com', options: { from: 'finstats@example.com' }, events: ['new_items'] });
  eq(strict.status, 200, strict.text);
  const refusedTest = await call(`/api/notifications/targets/${strict.json.target.id}/test`, { method: 'POST' });
  eq(refusedTest.json.ok, false, 'a certificate nobody trusts was accepted anyway');
  eq((await sink.seen()).filter((m) => m.path === 'smtp' && m.envelope.to.includes('<qa-inbox@example.com>')).length, 1,
    'a letter went out to a server whose certificate was refused');
});

await check('a mail server that answers its greeting with a line of spaces is a failed delivery, and the sender goes on', async () => {
  // A mail server of somebody's own choosing once made the mail library panic on its EHLO reply, in the one task
  // every notification goes through: nobody was told anything again until a restart. Now it is that delivery's failure.
  const net = await import('node:net');
  const hostile = net.createServer((s) => {
    s.on('error', () => {});
    s.write('220 qa-hostile\r\n');
    s.on('data', (b) => { if (/^EHLO/i.test(b.toString())) s.write('250-qa-hostile\r\n250  \r\n'); });
  });
  await new Promise((r) => hostile.listen(0, '127.0.0.1', r));
  try {
    const port = hostile.address().port;
    const made = await addTarget({ scope: 'server', kind: 'email', name: 'QA hostile mail', url: `smtp://127.0.0.1:${port}`,
      topic: 'qa-inbox@example.com', options: { from: 'finstats@example.com' }, events: ['failed_sign_ins'] });
    eq(made.status, 200, made.text);
    const id = made.json.target.id;
    // The Test button: an answer, not a dropped connection.
    const test = await call(`/api/notifications/targets/${id}/test`, { method: 'POST' });
    eq([test.status, test.json && test.json.ok], [200, false], test.text);
    assert(test.json.error && !/250|qa-hostile/.test(test.json.error), `the error was ${test.json.error}`);
    // The sender itself: a burst raises an event, its delivery is tried and noted as failed, never left untouched.
    const now = Math.floor(Date.now() / 1000);
    const rows = Array.from({ length: 6 }, (_, i) => `(${900300 + i}, ${now}, 'Failed login attempt', 'AuthenticationFailed', '${process.env.ADMIN_ID}', '198.51.100.99')`).join(',');
    writeSql(`INSERT OR REPLACE INTO server_events(id, date, name, type, user_id, remote_ip) VALUES ${rows};`);
    eq((await call('/api/tasks/sync_events/run', { method: 'POST' })).status, 202);
    await waitForTask('sync_events');
    let row = '';
    for (const end = Date.now() + 15000; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
      row = writeSql(`SELECT attempts || '|' || COALESCE(error, '') FROM notify_deliveries WHERE target_id = ${id} ORDER BY event_id DESC LIMIT 1;`);
      if (row && !row.startsWith('0|')) break;
    }
    assert(row, 'no delivery was queued for the hostile mail server');
    assert(!row.startsWith('0|') && row.split('|')[1], `the delivery was never tried, so the sender is gone: ${row}`);
    // And it is still there for everybody else: a plain destination's test after it still goes out.
    await sink.clear();
    const plain = await addTarget({ scope: 'server', kind: 'webhook', name: 'QA after hostile', url: `${SINK}/hook-after`, events: ['new_items'] });
    eq((await call(`/api/notifications/targets/${plain.json.target.id}/test`, { method: 'POST' })).json.ok, true);
    eq((await call(`/api/notifications/targets/${id}`, { method: 'DELETE' })).status, 200);
    eq((await call(`/api/notifications/targets/${plain.json.target.id}`, { method: 'DELETE' })).status, 200);
  } finally {
    hostile.close();
  }
});

await check('editing a destination keeps its address and token unless new ones are given, and never changes its kind', async () => {
  await sink.clear();
  const made = await addTarget({ scope: 'server', kind: 'webhook', name: 'QA editable', url: `${SINK}/hook-edit`, secret: 'qa-edit-token', events: ['new_items'] });
  eq(made.status, 200, made.text);
  const id = made.json.target.id;
  const listed = async () => (await ok('/api/notifications')).targets.find((x) => x.id === id);
  // The browser never had the address or the token, so an edit that does not send them must keep them.
  const edited = await call(`/api/notifications/targets/${id}`, { method: 'PUT', body: { name: 'QA edited', events: ['new_items', 'failed_sign_ins'], kind: 'discord' } });
  eq(edited.status, 200, edited.text);
  assert(!edited.text.includes('qa-edit-token') && !edited.text.includes('/hook-edit'), 'the edit answered with the address or the token');
  const now = await listed();
  eq([now.name, now.kind, now.has_secret, [...now.events].sort()], ['QA edited', 'webhook', true, ['failed_sign_ins', 'new_items']], 'what the edit kept and changed');
  eq((await call(`/api/notifications/targets/${id}/test`, { method: 'POST' })).json.ok, true);
  const [kept] = await sink.wait((m) => m.path === '/hook-edit' && m.body && m.body.event === 'test');
  assert(kept, 'after an edit without an address, the test went somewhere else');
  eq(kept.auth, 'Bearer qa-edit-token', 'the token was lost by an edit that did not send one');
  // A new address is used from then on; the token still stands.
  await sink.clear();
  eq((await call(`/api/notifications/targets/${id}`, { method: 'PUT', body: { url: `${SINK}/hook-edited` } })).status, 200);
  eq((await call(`/api/notifications/targets/${id}/test`, { method: 'POST' })).json.ok, true);
  const [moved] = await sink.wait((m) => m.path === '/hook-edited');
  assert(moved, 'the new address was not used');
  eq(moved.auth, 'Bearer qa-edit-token');
  eq((await sink.seen()).filter((m) => m.path === '/hook-edit').length, 0, 'the old address was still told');
  // Audited by name and kind, never by address or token.
  const audit = sql(`select detail from audit where kind = 'target_changed' and target = '${id}' order by id desc limit 1`);
  assert(audit && !audit.includes('hook-edit') && !audit.includes('qa-edit-token'), `the audit row: ${audit}`);
  // Nothing to edit, and something edited into nonsense.
  eq((await call('/api/notifications/targets/999999', { method: 'PUT', body: { name: 'x' } })).status, 404);
  eq((await call(`/api/notifications/targets/${id}`, { method: 'PUT', body: { url: 'ftp://nowhere' } })).status, 400, 'an address of another kind was saved');
  eq((await listed()).name, 'QA edited', 'a refused edit changed something');
});

await check('a personal destination cannot be re-aimed inside the network by an edit, and there are only so many of them', async () => {
  eq((await call(`/api/permissions/users/${process.env.USER_ID}`, { method: 'PUT', body: { permissions: ['sign_in', 'notify'] } })).status, 200);
  try {
    // An address literal outside every private range: no lookup needed to know it is public.
    const own = await addTarget({ as: 'user', kind: 'webhook', name: 'QA mine', url: 'http://203.0.113.10/hook', events: ['play_started'] });
    eq(own.status, 200, own.text);
    const id = own.json.target.id;
    const inside = await call(`/api/notifications/targets/${id}`, { as: 'user', method: 'PUT', body: { url: `${SINK}/hook` } });
    eq(inside.status, 400, `an edit aimed a personal destination at this network: ${inside.text}`);
    assert(/this network|public/i.test(inside.json.error), inside.json.error);
    eq((await call(`/api/notifications/targets/${id}`, { as: 'user', method: 'PUT', body: { name: 'QA still mine' } })).status, 200, 'renaming one was refused');
    // Five of one's own, and no sixth.
    for (let i = 2; i <= 5; i++) eq((await addTarget({ as: 'user', kind: 'webhook', name: `QA mine ${i}`, url: `http://203.0.113.${10 + i}/hook` })).status, 200, `own destination ${i}`);
    const sixth = await call('/api/notifications/targets', { as: 'user', method: 'POST', body: { kind: 'webhook', name: 'QA mine 6', url: 'http://203.0.113.20/hook' } });
    eq(sixth.status, 400, sixth.text);
    assert(/at most 5/i.test(sixth.json.error), sixth.json.error);
  } finally {
    for (const [id] of madeTargets.filter(([, as]) => as === 'user')) await call(`/api/notifications/targets/${id}`, { as: 'user', method: 'DELETE' });
    madeTargets.splice(0, madeTargets.length, ...madeTargets.filter(([, as]) => as !== 'user'));
    await call(`/api/permissions/users/${process.env.USER_ID}`, { method: 'PUT', body: { permissions: ['sign_in'] } });
  }
});

await check('the server as a whole has at most twenty destinations', async () => {
  const have = (await ok('/api/notifications')).targets.length;
  const extra = [];
  try {
    for (let i = have; i < 20; i++) {
      const r = await call('/api/notifications/targets', { method: 'POST', body: { scope: 'server', kind: 'webhook', name: `QA many ${i}`, url: `${SINK}/many-${i}` } });
      eq(r.status, 200, `destination ${i + 1}: ${r.text}`); extra.push(r.json.target.id);
    }
    const over = await call('/api/notifications/targets', { method: 'POST', body: { scope: 'server', kind: 'webhook', name: 'QA one too many', url: `${SINK}/many-x` } });
    eq(over.status, 400, over.text);
    assert(/at most 20/i.test(over.json.error), over.json.error);
  } finally {
    for (const id of extra) await call(`/api/notifications/targets/${id}`, { method: 'DELETE' });
  }
});

await check('every event the server raises on its own reaches a destination that asked for it, said once and without an address', async () => {
  // Producers that no check had ever set off: a service going quiet and coming back, the job that failed because of it,
  // a backup that could not be written, a request that became watchable, and somebody starting and stopping a film.
  await sink.clear();
  const { catalogue } = await ok('/api/notifications');
  const lowest = catalogue.severities.map((s) => s.key || s)[0];
  const kinds = ['service_down', 'service_back', 'task_failed', 'backup_failed', 'request_available', 'play_started', 'play_stopped'];
  for (const k of kinds) assert(catalogue.events.some((e) => (e.key || e) === k), `the catalogue does not offer ${k}`);
  const made = await addTarget({ scope: 'server', kind: 'webhook', name: 'QA everything', url: `${SINK}/hook-all`, events: kinds, min_severity: lowest });
  eq(made.status, 200, made.text);
  const arrived = (event, ms = 15000) => sink.wait((m) => m.path === '/hook-all' && m.body && m.body.event === event, ms);
  const run = async (task) => { eq((await call(`/api/tasks/${task}/run`, { method: 'POST' })).status, 202, task); return waitForTask(task); };

  // Sonarr and Radarr stop answering: each is said to be down once, and the job that needed them failed.
  await fetch(`${ARR}/__down?on=1`);
  try {
    const t = await run('sync_upcoming');
    eq(t.state, 'error', 'a calendar read from services answering 503 did not fail');
    const down = await arrived('service_down');
    assert(down.length >= 1, 'nobody was told a service stopped answering');
    assert(down.every((m) => /stopped answering|not answering|down/i.test(m.body.title + m.body.body)), JSON.stringify(down[0].body));
    const failed = await arrived('task_failed');
    assert(failed.length === 1 && /calendar|upcoming/i.test(JSON.stringify(failed[0].body)), `task_failed: ${JSON.stringify(failed.map((m) => m.body.title))}`);
    // Every service that is down is said once, each by its name. They are sent one after another, so the first to arrive is
    // not all of them: what has arrived is counted once it has stood still for a second.
    const settled = async () => { let all = [], n; do { n = all.length; await new Promise((r) => setTimeout(r, 1000)); all = await arrived('service_down', 200); } while (all.length !== n); return all.map((m) => m.body.title).sort(); };
    const said = await settled();
    eq(new Set(said).size, said.length, `a service was said to be down twice: ${said.join(' | ')}`);
    // Failing again is not news.
    await run('sync_upcoming');
    eq(await settled(), said, 'a service still down was announced again');
  } finally {
    await fetch(`${ARR}/__down?on=0`);
  }
  eq((await run('sync_upcoming')).state, 'ok');
  const back = await arrived('service_back');
  assert(back.length >= 1 && back.length === (await arrived('service_down', 200)).length, `${back.length} came back of the ones that went down`);

  // A backup with nowhere to go.
  const dir = path.join(process.env.QA_DATA, 'backups'), away = `${dir}.qa-away`;
  if (fs.existsSync(dir)) fs.renameSync(dir, away);
  fs.writeFileSync(dir, 'not a folder');
  try {
    eq((await call('/api/backups', { method: 'POST' })).status < 300, true, 'a backup could not even be asked for');
    const b = await waitForTask('backup');
    eq(b.state, 'error', 'a backup into a file that is not a folder succeeded');
    const [m] = await arrived('backup_failed');
    assert(m, 'nobody was told the backup failed');
    eq(m.body.severity === 'info', false, 'a failed backup is only information');
  } finally {
    fs.rmSync(dir, { force: true });
    if (fs.existsSync(away)) fs.renameSync(away, dir);
  }

  // A request becomes watchable.
  const open = (await call('/api/requests?status=open&per_page=100')).json.rows;
  assert(open.length, 'no open request is left to arrive');
  execFileSync('sqlite3', [process.env.QA_DB, "DELETE FROM settings WHERE key LIKE 'service:%:requests_open_at'"]);
  await fetch(`${ARR}/__arrive?id=${open[0].id.split(':')[1]}`);
  eq((await run('sync_requests')).state, 'ok');
  const [avail] = await arrived('request_available');
  assert(avail && JSON.stringify(avail.body).includes(open[0].title), `request_available for ${open[0].title}: ${JSON.stringify(avail && avail.body)}`);

  // Somebody starts a film and stops it.
  const film = sql("select id || '|' || name from items where type = 'Movie' order by name limit 1").split('|');
  const session = { Id: 'qa-notify-play-session', UserId: USER, UserName: 'sam', Client: 'Jellyfin Web', DeviceName: 'QA laptop', DeviceId: 'qa-notify-device',
    ApplicationVersion: '10.11.0', RemoteEndPoint: '203.0.113.55',
    NowPlayingItem: { Id: film[0], Name: film[1], Type: 'Movie', RunTimeTicks: 6e10, Container: 'mkv', MediaStreams: [{ Type: 'Video', Codec: 'h264', Width: 1920, Height: 1080, Index: 0 }] },
    PlayState: { PositionTicks: 0, IsPaused: false, PlayMethod: 'DirectPlay' } };
  await fetch(`${JF}/qa/idle?on=0`);
  await fetch(`${JF}/qa/extra`, { method: 'POST', body: JSON.stringify([session]) });
  try {
    const [started] = await arrived('play_started', 20000);
    assert(started && JSON.stringify(started.body).includes(film[1]) && /sam/.test(started.body.title), `play_started: ${JSON.stringify(started && started.body)}`);
    assert(!JSON.stringify(started.body).includes('203.0.113.55'), 'a destination that did not ask for addresses was told where the play came from');
    // The pretend Jellyfin named them as Jellyfin does; the play is kept, and the message links to the title, as finstats names them.
    eq(sql("select user_id || ' ' || item_id from playbacks where device_id = 'qa-notify-device' order by id desc limit 1"), `${USER} ${film[0]}`, 'the play, by the ids finstats keeps');
    // (With no address for finstats set, the message itself carries no link: what is kept is where it would lead.)
    eq(sql("select link from notify_events where kind = 'play_started' order by id desc limit 1"), `/items/${film[0]}`, 'the message links to the title by the id finstats keeps');
    // Long enough to be kept: a play of under two seconds is an accidental click, dropped and never announced as ended.
    for (let i = 0; i < 100 && Number(sql("select ifnull(max(duration_s), 0) from playbacks where device_id = 'qa-notify-device'")) < 3; i++) await new Promise((r) => setTimeout(r, 200));
  } finally {
    await fetch(`${JF}/qa/extra`, { method: 'POST', body: '[]' });
  }
  const [stopped] = await arrived('play_stopped', 20000);
  assert(stopped && /stopped watching/.test(stopped.body.title) && JSON.stringify(stopped.body).includes(film[1]), `play_stopped: ${JSON.stringify(stopped && stopped.body)}`);
  // Each was said once.
  await new Promise((r) => setTimeout(r, 1000));
  const said = (await sink.seen()).filter((m) => m.path === '/hook-all').map((m) => m.body.event);
  for (const k of ['task_failed', 'backup_failed', 'play_started', 'play_stopped']) eq(said.filter((e) => e === k).length, 1, `${k} was said ${said.filter((e) => e === k).length} times`);
});

// Leave the instance as it was found: the pages after this one are about everything else.
for (const [id, as] of madeTargets) await call(`/api/notifications/targets/${id}`, { as, method: 'DELETE' });
await sink.clear();

section("Jellyfin's own jobs");
await check('while a job runs, the backend times it by itself, with nobody reading the page', async () => {
  // 2.0.7: the estimate was measured only from readings a page made while it was open, plus one every five minutes,
  // so a page opened on a running job said "ETA…" until it had watched the percentage move itself. Now finstats reads
  // Jellyfin's jobs every ten seconds while one runs, and the first read of the page carries an earned estimate.
  const from = (await (await fetch(`${JF}/qa/requests`)).json()).total;
  await new Promise((r) => setTimeout(r, 25000));
  const asked = (await (await fetch(`${JF}/qa/requests?since=${from}`)).json()).requests;
  const by_itself = asked.filter((q) => /^GET \/ScheduledTasks/.test(q)).length;
  assert(by_itself >= 2, `${by_itself} read(s) of Jellyfin's jobs in 25 s with a job running and nobody looking`);
  const d = await ok('/api/jellyfin/jobs');
  const seg = d.jobs.find((j) => j.running);
  assert(seg && seg.eta_s > 0, `the first read of the page had no estimate: ${JSON.stringify(seg && [seg.eta_s, d.fetched_at - seg.watching_since])}`);
});
await check('what Jellyfin is doing right now, in words that are not the name of the code', async () => {
  const d = await ok('/api/jellyfin/jobs');
  hasKeys(d, ['jobs', 'running', 'fetched_at']);
  const by = (name) => d.jobs.find((j) => j.name === name);
  eq(d.running, 1, 'the pretend server has exactly one job running');
  eq(d.jobs[0].name, 'Detect and Analyze Media Segments', 'what is running is not at the bottom of the list');

  const seg = by('Detect and Analyze Media Segments');
  assert(seg.running && seg.progress > 0 && seg.progress <= 100, JSON.stringify([seg.running, seg.progress]));
  // Never a number that was not measured: an estimate may exist only once *this* run has been watched
  // moving for a few seconds, never worked out from how long the last run took. Whether the start-up
  // read of the task list has already happened is a race, so the rule is what is held here; the check
  // below proves the other half: that a measured estimate does turn up, and moves.
  assert(seg.eta_s === null || d.fetched_at - seg.watching_since >= 5, `an estimate after ${d.fetched_at - seg.watching_since}s of watching this run`);
  assert(seg.known && /skip/i.test(seg.what) && seg.what.length > 120, `the job people ask about is not explained: ${seg.what}`);
  assert(!/^Detect and Analyze/.test(seg.what), 'the explanation must not just repeat the name');
  eq(seg.schedule, ['when Jellyfin starts']);

  const lib = by('Scan Media Library');
  eq(lib.running, false);
  eq(lib.schedule, ['every day at 03:00', 'every 12 hours']);
  assert(lib.next_at > d.fetched_at - 86400, 'an interval trigger gives a real next run');
  assert(/FinStats reads your library/.test(lib.what), lib.what);
  eq(lib.last_result, 'Completed');
  assert(lib.last_duration_s >= 190 && lib.last_duration_s <= 210, `last run took ${lib.last_duration_s}s`);

  // A task from a plugin: finstats says it does not know it, and passes on what Jellyfin says.
  const plugin = by('Tidy the widgets');
  eq(plugin.known, false);
  assert(plugin.what.startsWith('Tidies the widgets'), plugin.what);
  eq(plugin.last_result, 'Failed');
  // One that never ran says so rather than inventing a result.
  eq(by('Generate Trickplay Images').last_run_at, null);
  // Hidden ones are included: "everything running" must not leave anything out.
  assert(by('Clean Cache Directory').hidden === true, 'a task Jellyfin hides is missing');
});
await check('an estimate turns up once the percentage has been watched moving, and not before', async () => {
  // The fault these two checks exist for: an estimate worked out afresh from the last run every time,
  // which left "about 2 minutes left" on the screen for a quarter of an hour while nothing happened.
  // There is now no number at all until one has been measured, and then it is one that was measured.
  const running = () => ok('/api/jellyfin/jobs').then((d) => d.jobs.find((j) => j.running));
  const first = await running();
  await new Promise((r) => setTimeout(r, 6000));
  const later = await running();
  assert(later.progress !== first.progress, 'the pretend job stopped moving; the rest of this proves nothing');
  assert(later.eta_s > 0, `six seconds of watching a job climb a point a second gave no estimate: ${later.eta_s}`);
  // It is the pace of *this* run, not the length of the last one. The pretend job climbs 1% every two
  // seconds, so the truth is (100 − progress) × 2 s; the last run of it took an hour, which is what the
  // removed fallback would have said. A wide band, because the rate is measured over a window that
  // slides: what matters is which of the two numbers it is anywhere near.
  const truth = (100 - later.progress) * 2;
  assert(Math.abs(later.eta_s - truth) < truth * 0.35, `estimate ${later.eta_s}s against a measured ${truth.toFixed(0)}s`);
  // It trends down as the job climbs, but the rate is measured over a window that slides, so two
  // readings can jitter a little either way; the band check above is what proves it is measured. A
  // large jump up would mean it is not measuring at all, so allow only modest wobble.
  assert(later.eta_s <= first.eta_s * 1.3, `the estimate ran away upward: ${first.eta_s} then ${later.eta_s}`);
  assert(later.unchanged_for_s != null && later.unchanged_for_s < 6, `a moving job reads as stuck for ${later.unchanged_for_s}s`);
  assert(later.watching_since <= first.watching_since, 'the run was forgotten between two reads');
});
await check('the jobs list is one read of Jellyfin however many people watch it, and is not for everyone', async () => {
  const before = Number((await (await fetch(`${JF}/qa/asked`)).json()).asked ?? 0);
  const many = await Promise.all(Array.from({ length: 10 }, () => call('/api/jellyfin/jobs')));
  assert(many.every((r) => r.status === 200), 'a request failed');
  const first = many[0].json.fetched_at;
  assert(many.every((r) => r.json.fetched_at === first), 'ten watchers meant ten reads of Jellyfin');
  eq((await call('/api/jellyfin/jobs', { as: 'user' })).status, 403, 'the server\'s own jobs are server business');
  eq((await call('/api/jellyfin/jobs', { as: null })).status, 401);
  assert(Number((await (await fetch(`${JF}/qa/asked`)).json()).asked ?? 0) >= before, 'sanity');
});


// ---------------------------------------------------------------- signing in
section('Signing in');
// Every sign-in check comes from its own loopback address, so the limiter's count for one never
// reaches another, and 127.0.0.1, which the rest of the run uses, is never locked out by a check.
const PASSWORD = 'qa-correct-horse';                 // what the pretend Jellyfin accepts
const cookieOf = (r) => String(r.headers['set-cookie'] || '');
const tokenOf = (r) => (cookieOf(r).match(/finstats_session=([hp]?[0-9a-f]+)/) || [])[1] || null;

await check('a correct sign-in mints finstats’ own session, and hands the browser a locked-down cookie', async () => {
  const r = await from('127.0.0.2', '/api/auth/login', { body: { username: 'sam', password: PASSWORD } });
  eq(r.status, 200, r.text);
  eq(r.json.user.name, 'sam'); eq(r.json.user.is_admin, false);
  // Jellyfin answered the sign-in with its own id for him; who is signed in is the person finstats keeps, and no second one.
  eq(r.json.user.id, USER, 'the person signed in, by the id finstats keeps');
  eq(sql(`select group_concat(id) from users where id like '%${bare(USER)}'`), USER, 'the sign-in made another person of him');
  eq(sql(`select count(*) from sessions where user_id like '%${bare(USER)}' and user_id <> '${USER}'`), '0', 'a session under another id of his');
  const cookie = cookieOf(r);
  for (const flag of ['HttpOnly', 'SameSite=Lax', 'Path=/']) assert(cookie.includes(flag), `the cookie has no ${flag}: ${cookie}`);
  assert(/Max-Age=25920\d\d/.test(cookie), `no 30-day Max-Age: ${cookie}`);
  const token = tokenOf(r);
  assert(token && /^[hp][0-9a-f]{64}$/.test(token), `the token is ${token && token.length} characters: a mark of where it began, then 64 hex`);
  assert(!r.text.includes(token), 'the token is in the body as well as the cookie');
  // It is finstats' own token, not Jellyfin's, and it is not the password in disguise.
  assert(!r.text.includes(PASSWORD), 'the password came back');
  eq((await call('/api/auth/me', { as: null, headers: { Cookie: `finstats_session=${token}` } })).status, 200);
});

await check('behind https the cookie is Secure as well, and behind plain http it is not', async () => {
  const s = await from('127.0.0.3', '/api/auth/login', { body: { username: 'sam', password: PASSWORD }, headers: { 'X-Forwarded-Proto': 'https' } });
  assert(cookieOf(s).includes('; Secure'), `no Secure behind https: ${cookieOf(s)}`);
  const p = await from('127.0.0.4', '/api/auth/login', { body: { username: 'sam', password: PASSWORD } });
  assert(!cookieOf(p).includes('Secure'), 'Secure over plain http would make the cookie unusable');
});

await check('finstats leaves no Jellyfin session behind: every token it was handed is logged out again', async () => {
  const d = await (await fetch(`${JF}/qa/logins`)).json();
  assert(d.handedOut.length >= 3, `only ${d.handedOut.length} sign-ins reached Jellyfin`);
  const left = d.handedOut.filter((t) => !d.loggedOut.includes(t));
  assert(!left.length, `${left.length} Jellyfin session(s) were left open`);
});

await check('a wrong password and a name nobody has are the same answer, word for word', async () => {
  const wrong = await from('127.0.0.5', '/api/auth/login', { body: { username: 'sam', password: 'not-it' } });
  const nobody = await from('127.0.0.6', '/api/auth/login', { body: { username: 'no-such-person', password: 'not-it' } });
  eq(wrong.status, 401, wrong.text); eq(nobody.status, 401, nobody.text);
  eq(wrong.json.error, nobody.json.error, 'the answers differ, so the form says which names exist');
});

await check('an empty user name and a body that is not JSON are refused before Jellyfin is troubled', async () => {
  const before = (await (await fetch(`${JF}/qa/logins`)).json()).handedOut.length;
  eq((await from('127.0.0.7', '/api/auth/login', { body: { username: '   ', password: PASSWORD } })).status, 400);
  const junk = await from('127.0.0.7', '/api/auth/login', { headers: { 'Content-Type': 'application/json' }, body: undefined });
  assert([400, 415, 422].includes(junk.status), `an empty body → ${junk.status}`);
  eq((await (await fetch(`${JF}/qa/logins`)).json()).handedOut.length, before, 'a refused sign-in still asked Jellyfin');
});

await check('signing out ends the session on the server, not only in the browser', async () => {
  const token = tokenOf(await from('127.0.0.8', '/api/auth/login', { body: { username: 'sam', password: PASSWORD } }));
  const as = { as: null, headers: { Cookie: `finstats_session=${token}` } };
  eq((await call('/api/auth/me', as)).status, 200, 'the new session does not work');
  const out = await call('/api/auth/logout', { ...as, method: 'POST' });
  eq(out.status, 200);
  assert(/Max-Age=0/.test(String(out.headers.get('set-cookie'))), 'the cookie was not cleared');
  eq((await call('/api/auth/me', as)).status, 401, 'the token still opens the door after signing out');
  eq(Number(sql(`select count(*) from sessions where token_hash = '${createHash('sha256').update(token).digest('hex')}'`)), 0, 'the row is still there');
});

await check('a session that has run out, a truncated token and a re-cased one are all 401', async () => {
  const token = tokenOf(await from('127.0.0.9', '/api/auth/login', { body: { username: 'sam', password: PASSWORD } }));
  for (const t of [token.slice(0, 63), token.toUpperCase(), `${token}0`, ' ' + token]) {
    eq((await call('/api/auth/me', { as: null, headers: { Cookie: `finstats_session=${t}` } })).status, 401, `“${t.slice(0, 8)}…” was accepted`);
  }
  // Expiry is checked on the way in, not only when the row is swept up.
  const expired = 'qa-expired-token-' + Date.now();
  const hash = createHash('sha256').update(expired).digest('hex');
  execFileSync('sqlite3', [process.env.QA_DB, `INSERT OR REPLACE INTO sessions(token_hash, user_id, user_name, is_admin, created_at, expires_at, ip, user_agent) VALUES ('${hash}', '${USER}', 'sam', 0, 1, 1, NULL, NULL)`]);
  eq((await call('/api/auth/me', { as: null, headers: { Cookie: `finstats_session=${expired}` } })).status, 401, 'an expired session still works');
});

await check('ten wrong guesses lock that address out, and nothing lets it back in but time or a right one', async () => {
  const guess = (ip, password = 'not-it') => from(ip, '/api/auth/login', { body: { username: 'sam', password } });
  let last = null;
  for (let i = 0; i < 10; i++) { last = await guess('127.0.0.10'); eq(last.status, 401, `guess ${i + 1} → ${last.status}`); }
  last = await guess('127.0.0.10');
  eq(last.status, 429, `the eleventh guess → ${last.status}`);
  assert(/try again/i.test(last.json.error), last.json.error);
  // A header a reverse proxy would set is not a way round it: finstats only believes it with FINSTATS_TRUST_PROXY.
  const spoofed = await from('127.0.0.10', '/api/auth/login', { body: { username: 'sam', password: 'not-it' }, headers: { 'X-Forwarded-For': '203.0.113.9' } });
  eq(spoofed.status, 429, 'X-Forwarded-For got round the limiter');
  // Even the right password is refused while the address is locked out.
  eq((await guess('127.0.0.10', PASSWORD)).status, 429, 'the lock-out is only about wrong passwords');
  // The count is that address's own, and a sign-in that works gives back its own attempt and no more (2.3.1): clearing
  // the count let anybody with an account guess nine, sign in as themselves, and guess nine more, for ever.
  eq((await guess('127.0.0.11')).status, 401, 'one address locked out another');
  for (let i = 0; i < 8; i++) await guess('127.0.0.11');
  eq((await guess('127.0.0.11', PASSWORD)).status, 200, 'the tenth attempt, correct, should still be let in');
  eq((await guess('127.0.0.11')).status, 401, 'a successful sign-in counted against the address');
  eq((await guess('127.0.0.11')).status, 429, 'a successful sign-in forgave the guesses before it');
});

await check('somebody who may not sign in is told so, and gets no session', async () => {
  const closed = await call('/api/settings', { method: 'PUT', body: { allow_user_login: false } });
  eq(closed.status, 200, closed.text);
  try {
    const r = await from('127.0.0.12', '/api/auth/login', { body: { username: 'maria', password: PASSWORD } });
    // Once the users are read, a name that may not use finstats is answered as a wrong password, without asking Jellyfin:
    // telling them apart said which names are somebody, and asking Jellyfin locked accounts from finstats' own address.
    eq(r.status, 401, r.text);
    assert(!tokenOf(r), 'a session was minted for someone who may not sign in');
    // …and one grant is enough for that one person.
    const maria = sql("select id from users where name = 'maria'");
    eq((await call(`/api/permissions/users/${maria}`, { method: 'PUT', body: { permissions: ['sign_in'] } })).status, 200);
    const allowed = await from('127.0.0.13', '/api/auth/login', { body: { username: 'maria', password: PASSWORD } });
    eq(allowed.status, 200, allowed.text);
    eq((await call(`/api/permissions/users/${maria}`, { method: 'PUT', body: { permissions: [] } })).status, 200);
  } finally {
    await call('/api/settings', { method: 'PUT', body: { allow_user_login: true } });
  }
});

// ---------------------------------------------------------------- signing in with a code (2.5.0)
section('Signing in with Quick Connect');
const quick = async (path, params = {}) => { const r = await fetch(`${JF}/qa/quick${path}?${new URLSearchParams(params)}`); return r.status === 200 ? r.json() : { status: r.status }; };
const QC = '/api/auth/quick-connect';
/** A code asked for from `ip`: what finstats said, and the headers the browser that asked sends with its cookie. */
const askCode = async (ip, headers = {}) => {
  const r = await from(ip, QC, { headers });
  const pair = (cookieOf(r).match(/(?:__Host-)?finstats_quick=[0-9a-f]+/) || [])[0];
  return { ...r, ...r.json, browser: { ...headers, Cookie: pair || '' } };
};
const askAbout = (ip, c, headers = c.browser) => from(ip, `${QC}/${c.id}`, { headers });
const approve = (c, name) => quick('/approve', { code: c.code, name });
const aSecond = () => new Promise((r) => setTimeout(r, 1050));

await check('a code approved in Jellyfin signs in the browser that shows it, as a password does', async () => {
  eq(await ok(QC, { as: null }), { enabled: true });
  const c = await askCode('127.0.8.1');
  eq(c.status, 200, c.text);
  eq(Object.keys(c.json).sort(), ['code', 'expires_at', 'id']);
  assert(/^\d{6}$/.test(c.code) && /^[0-9a-f]{32}$/.test(c.id), c.text);
  assert(Math.abs(c.expires_at - Date.now() / 1000 - 600) < 5, `not ten minutes: ${c.expires_at}`);
  for (const flag of ['HttpOnly', 'SameSite=Strict', 'Path=/']) assert(cookieOf(c).includes(flag), cookieOf(c));
  eq((await askAbout('127.0.8.1', c)).json, { state: 'waiting' });
  eq(await approve(c, 'sam'), true);
  await aSecond();
  const r = await askAbout('127.0.8.1', c);
  eq(r.status, 200, r.text);
  const byPassword = await from('127.0.8.2', '/api/auth/login', { body: { username: 'sam', password: PASSWORD } });
  eq(r.json, byPassword.json, 'another answer than a password gets');
  for (const flag of ['HttpOnly', 'SameSite=Lax', 'Max-Age=2592000']) assert(cookieOf(r).includes(flag), cookieOf(r));
  const me = (await call('/api/auth/me', { as: null, headers: { Cookie: `finstats_session=${tokenOf(r)}` } })).json.user;
  eq([me.name, me.id, r.json.user.id], ['sam', USER, USER], 'the person signed in, by the id finstats keeps');
  eq((await askAbout('127.0.8.1', c)).status, 404, 'a code is used once');
  const { handedOut, loggedOut } = await (await fetch(`${JF}/qa/logins`)).json();
  eq(handedOut.filter((t) => !loggedOut.includes(t)), [], 'a Jellyfin session was left open');
  eq(sql("select detail from audit where kind = 'sign_in' and user_name = 'sam' order by id desc limit 2").split('\n'), ['{}', '{"via":"quick_connect"}'], 'the audit log does not say how');
});
await check('an attempt belongs to the browser that began it: to any other it is not there', async () => {
  const mine = await askCode('127.0.8.3'), theirs = await askCode('127.0.8.4');
  await approve(mine, 'sam');
  const strange = await from('127.0.8.4', `${QC}/${'0'.repeat(32)}`, { headers: theirs.browser });
  eq(strange.status, 404);
  for (const [what, headers] of [['no cookie', {}], ['another browser’s', theirs.browser], ['a session that is signed in', { Cookie: `finstats_session=${process.env.USER_TOKEN}` }]]) {
    const r = await askAbout('127.0.8.4', mine, headers);
    eq([r.status, r.json, cookieOf(r)], [404, strange.json, ''], what);
  }
  eq((await from('127.0.8.4', `${QC}/${mine.id}`, { method: 'DELETE', headers: theirs.browser })).status, 200);
  eq((await from('127.0.8.3', `${QC}/${mine.id}`, { headers: mine.browser, origin: 'https://evil.example' })).status, 403, 'another site finished it');
  eq((await askAbout('127.0.8.3', mine)).status, 200, 'its own browser');
  eq((await from('127.0.8.4', `${QC}/${theirs.id}`, { method: 'DELETE', headers: theirs.browser })).status, 200);
  eq((await askAbout('127.0.8.4', theirs)).status, 404, 'given up');
});
await check('on https the attempt is held by a cookie no other host can set', async () => {
  const c = await askCode('127.0.8.5', { 'X-Forwarded-Proto': 'https' });
  assert(/^__Host-finstats_quick=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=600; Secure/.test(cookieOf(c)), cookieOf(c));
  await approve(c, 'sam');
  eq((await askAbout('127.0.8.5', c, { 'X-Forwarded-Proto': 'https', Cookie: c.browser.Cookie.replace('__Host-', '') })).status, 404, 'a plain cookie was taken for it');
  assert(/__Host-finstats_session=h/.test(cookieOf(await askAbout('127.0.8.5', c))), 'no https session');
});
await check('who may not use finstats, or is kept home by Jellyfin, is refused after approving as after a password', async () => {
  const maria = sql("select id from users where name = 'maria'");
  await call('/api/settings', { method: 'PUT', body: { allow_user_login: false } });
  try {
    const c = await askCode('127.0.8.6');
    await approve(c, 'maria');
    const r = await askAbout('127.0.8.6', c);
    eq([r.status, tokenOf(r)], [403, null], r.text);
    eq((await askAbout('127.0.8.6', c)).status, 404, 'a refused code can be asked about again');
    eq(sql(`select count(*) from audit where kind = 'sign_in_refused' and user_id = '${maria}' and detail = '{"via":"quick_connect"}'`), '1');
  } finally { await call('/api/settings', { method: 'PUT', body: { allow_user_login: true } }); }
  const away = { 'X-Forwarded-For': '203.0.113.7' };   // a proxy nobody named: no address to call home
  await fetch(`${JF}/qa/policy?name=priya&remote=0`);
  try {
    const c = await askCode('127.0.8.7');
    await approve(c, 'priya');
    const r = await askAbout('127.0.8.7', c, { ...c.browser, ...away });
    eq([r.status, tokenOf(r)], [403, null], r.text);
    const home = await askCode('127.0.8.7');
    await approve(home, 'priya');
    eq((await askAbout('127.0.8.7', home)).status, 200, 'at home');
  } finally { await fetch(`${JF}/qa/policy?name=priya&remote=1`); }
  const { handedOut, loggedOut } = await (await fetch(`${JF}/qa/logins`)).json();
  eq(handedOut.filter((t) => !loggedOut.includes(t)), [], 'a refusal left the Jellyfin session open');
});
await check('a code Jellyfin no longer knows is over in finstats too', async () => {
  const c = await askCode('127.0.8.8');
  await quick('/age', { ms: 10 * 60_000 });
  const r = await askAbout('127.0.8.8', c);
  eq(r.status, 404, r.text);
});
await check('Jellyfin is asked once a second about a code at most, and the codes are counted per address', async () => {
  const asked = async (n) => { const r = await (await fetch(`${JF}/qa/requests?since=${n}`)).json(); return r.requests || r; };
  const before = (await asked(0)).length;
  const c = await askCode('127.0.8.9');
  const storm = await Promise.all(Array.from({ length: 60 }, () => askAbout('127.0.8.9', c)));
  assert(storm.every((r) => r.json && r.json.state === 'waiting'), 'a question failed');
  const about = (await asked(before)).filter((r) => r.includes('/QuickConnect/Connect'));
  assert(about.length <= 2, `${about.length} questions to Jellyfin`);
  // Five wait at once for one address, the sixth is refused and Jellyfin is not asked for it…
  for (let i = 0; i < 4; i++) eq((await askCode('127.0.8.9')).status, 200, `code ${i + 2}`);
  const codes = (await quick('')).codes.length;
  eq((await askCode('127.0.8.9')).status, 429);
  eq((await quick('')).codes.length, codes, 'Jellyfin made a code for a refused request');
  // …a guess at an id costs what a code does, and none of it is a password tried.
  for (let i = 0; i < 10; i++) eq((await from('127.0.8.10', `${QC}/${'f'.repeat(32)}`)).status, 404);
  eq((await from('127.0.8.10', `${QC}/${'f'.repeat(32)}`)).status, 429);
  eq((await askCode('127.0.8.10')).status, 429);
  eq((await from('127.0.8.10', '/api/auth/login', { body: { username: 'sam', password: PASSWORD } })).status, 200, 'the password was locked out with it');
});
await check('Jellyfin’s secret is in no answer and not in the log, and switched off in Jellyfin nothing is offered', async () => {
  const c = await askCode('127.0.8.11');
  const waiting = await askAbout('127.0.8.11', c);
  // Off while a code waits: the next question says so (Jellyfin answers 401), and so does everything after it.
  await quick('', { on: 0 });
  await aSecond();
  const off = await askAbout('127.0.8.11', c);
  try {
    eq(off.status, 409, off.text);
    eq(await ok(QC, { as: null }), { enabled: false });
    const codes = (await quick('')).codes.length;
    const none = await askCode('127.0.8.12');
    eq([none.status, none.browser.Cookie], [409, ''], none.text);
    eq((await quick('')).codes.length, codes);
    const { codes: all } = await quick('');
    assert(all.length > 10, 'sanity: the codes of the checks above');
    const log = fs.readFileSync(process.env.QA_LOG, 'utf8');
    for (const { Secret, Code } of all) {
      for (const r of [c, waiting, off, none]) assert(!r.text.includes(Secret) && !cookieOf(r).includes(Secret), 'the secret reached the browser');
      assert(!log.includes(Secret) && !log.includes(`code ${Code}`), 'the secret is in the log');
    }
  } finally { await quick('', { on: 1 }); }
});

// ---------------------------------------------------------------- the wizard is over
section('The wizard cannot be run a second time');
await check('an installed finstats refuses setup, from anyone, and keeps the Jellyfin it has', async () => {
  for (const as of [null, 'user', 'admin']) {
    eq((await call('/api/setup', { as, method: 'POST', body: { url: 'http://evil.example', username: 'x', password: 'y' } })).status, 409, `setup as ${as}`);
    eq((await call('/api/setup/test', { as, method: 'POST', body: { url: 'http://evil.example' } })).status, 409, `setup/test as ${as}`);
  }
  eq(sql("select value from settings where key='jellyfin_api_key'"), 'qa-secret-api-key', 'the key changed');
  assert(sql("select value from settings where key='jellyfin_url'").includes(new URL(JF).port), 'the address changed');
});

// ---------------------------------------------------------------- permissions, one at a time
section('Permissions: each grant opens exactly what it names');
const grant = async (keys) => { const r = await call(`/api/permissions/users/${USER}`, { method: 'PUT', body: { permissions: keys } }); eq(r.status, 200, r.text); };
const OTHER_NAMES = sql(`select group_concat(name, '|') from users where id <> '${USER}'`).split('|').filter(Boolean);
const OTHER_IPS = sql(`select group_concat(distinct remote_ip) from playbacks where user_id <> '${USER}' and remote_ip is not null`).split(',').filter(Boolean).slice(0, 12);
// Every GET the UI can reach, asked as somebody who has been given nothing beyond the right to sign in.
const COMPANIONS = sql(`select distinct coalesce(u.name, p.user_name) from playbacks p left join users u on u.id = p.user_id
  where p.group_id in (select group_id from playbacks where user_id = '${USER}' and group_id is not null) and p.user_id <> '${USER}'`).split('\n').filter(Boolean);
const EVERY_GET = [
  '/api/summary', '/api/now-playing', '/api/stats/overview?days=0', '/api/stats/top?kind=users&days=0', '/api/stats/top?kind=series&days=0',
  '/api/stats/heatmap?days=0', '/api/stats/playback?days=0', '/api/stats/insights?days=0', '/api/stats/files?days=0', '/api/stats/groups?days=0', '/api/library/insights', '/api/keys', '/api/audit',
  '/api/library/recent', '/api/recap?year=2025', '/api/activity?days=0&per_page=200', '/api/users', '/api/libraries', '/api/search?q=a',
  '/api/security', '/api/security/alerts', '/api/outbound', '/api/services', '/api/notifications', '/api/notifications/history',
  '/api/downloads', '/api/downloads/history', '/api/upcoming', '/api/requests', '/api/requests/summary', '/api/jellyfin/jobs',
  '/api/events', '/api/tasks', '/api/settings', '/api/permissions', '/api/backups', '/api/server', '/api/changelog', '/api/licenses',
  `/api/items/${series}?days=0`, `/api/people/${person}?days=0`, `/api/libraries/${library}?days=0`,
  `/api/users/${USER}?days=0`, `/api/users/${USER}/shows`, `/api/users/${USER}/timeline`,
];
await check(`somebody with nothing granted is told no, or told nothing about anybody else (${EVERY_GET.length} endpoints)`, async () => {
  await grant(['sign_in']);
  const leaks = [];
  for (const p of EVERY_GET) {
    const r = await call(p, { as: 'user' });
    if (r.status === 403) continue;
    if (r.status !== 200) { leaks.push(`${p} → ${r.status}`); continue; }
    // The release notes are finstats' own prose, whose examples are invented names on purpose, and the
    // licences are other people's prose: both are the same for everybody and hold nothing about anybody here.
    // Who somebody watched with is theirs to see (the HTTP API page, v0.7): the group answer may name a
    // companion, and nobody else.
    const allowed = p.startsWith('/api/stats/groups') ? COMPANIONS : [];
    if (!p.startsWith('/api/changelog') && !p.startsWith('/api/licenses')) for (const n of OTHER_NAMES) if (!allowed.includes(n) && new RegExp(`"[^"]*\\b${n}\\b[^"]*"`).test(r.text)) leaks.push(`${p} names ${n}`);
    for (const ip of OTHER_IPS) if (r.text.includes(ip)) leaks.push(`${p} gives out ${ip}`);
    if (r.text.includes('/media/')) leaks.push(`${p} gives out a file path`);
  }
  assert(!leaks.length, leaks.join('\n'));
  return `${EVERY_GET.length} checked`;
});

// What each grant is supposed to open, and nothing beyond it.
const asUser = async (p) => call(p, { as: 'user' });
const canSee = async () => {
  const a = await asUser('/api/activity?days=0&per_page=100');
  const rows = a.status === 200 ? a.json.rows : [];
  const item = await asUser(`/api/items/${movie}?days=0`);
  return {
    others: rows.some((r) => r.user_id !== USER),
    addresses: rows.some((r) => r.remote_ip != null),
    paths: item.status === 200 && item.json.item.path != null,
    security: (await asUser('/api/security')).status === 200,
    server: (await asUser('/api/server')).status === 200,
    log: (await asUser('/api/events')).status === 200,
    queue: (await asUser('/api/downloads')).status === 200,
    settings: (await asUser('/api/settings')).status === 200,
    files: ((await asUser('/api/stats/files?days=0')).json || {}).broken?.length > 0,
    audit: (await asUser('/api/audit')).status === 200,   // administrators only: never true for the suite's viewer
  };
};
const GRANTS = [
  [[], { others: false, addresses: false, paths: false, security: false, server: false, log: false, queue: false, settings: false, files: false, audit: false }],
  [['see_everyone'], { others: true, addresses: false, paths: false, security: false, server: false, log: false, queue: false, settings: false, files: true, audit: false }],
  [['see_network'], { others: false, addresses: true, paths: false, security: false, server: false, log: false, queue: false, settings: false, files: false, audit: false }],
  [['see_everyone', 'see_network'], { others: true, addresses: true, paths: false, security: true, server: false, log: false, queue: false, settings: false, files: true, audit: false }],
  [['see_server'], { others: false, addresses: false, paths: true, security: false, server: true, log: true, queue: false, settings: false, files: false, audit: false }],
  [['see_downloads'], { others: false, addresses: false, paths: false, security: false, server: false, log: false, queue: true, settings: false, files: false, audit: false }],
  [['manage'], { others: false, addresses: false, paths: false, security: false, server: false, log: false, queue: false, settings: true, files: false, audit: false }],
];
for (const [keys, want] of GRANTS) {
  await check(`granted ${keys.length ? keys.join(' + ') : 'nothing but signing in'}`, async () => {
    await grant(['sign_in', ...keys]);
    const got = await canSee();
    const wrong = Object.keys(want).filter((k) => got[k] !== want[k]).map((k) => `${k}: ${got[k]}, expected ${want[k]}`);
    assert(!wrong.length, wrong.join('; '));
  });
}
await check('the Server page gives device ids only with see_network as well', async () => {
  // 2.0.3: /api/server listed every device id for anybody with see_server.
  await grant(['sign_in', 'see_server']);
  const d = (await asUser('/api/server')).json.devices;
  assert(d.length > 0, 'no devices to look at');
  assert(d.every((x) => x.device_id == null), `a device id leaked: ${JSON.stringify(d[0])}`);
  await grant(['sign_in', 'see_server', 'see_network']);
  assert((await asUser('/api/server')).json.devices.some((x) => x.device_id != null), 'see_network did not bring them back');
});
await check('places need both keys: seeing everyone is not seeing where they were', async () => {
  await grant(['sign_in', 'see_everyone']);
  eq((await asUser('/api/security')).status, 403, 'see_everyone alone opened the map');
  await grant(['sign_in', 'see_network']);
  eq((await asUser('/api/security')).status, 403, 'see_network alone opened the map');
  await grant(['sign_in', 'see_everyone', 'see_network']);
  eq((await asUser('/api/security')).status, 200);
  // Failed sign-ins are the server's own business on top of that.
  assert(!(await asUser('/api/security')).json.failed.length, 'failed sign-ins without see_server');
  await grant(['sign_in', 'see_everyone', 'see_network', 'see_server']);
  assert((await asUser('/api/security')).json.failed.length > 0, 'see_server did not add the failed sign-ins');
});
await check('a grant taken away applies to the very next request, with no new sign-in', async () => {
  await grant(['sign_in', 'see_everyone']);
  assert((await asUser('/api/users')).json.users.length > 1, 'the grant did not apply');
  await grant(['sign_in']);
  eq((await asUser('/api/users')).json.users.map((u) => u.id), [USER], 'the old permissions were still in force');
});
await check('the defaults everybody gets are an administrator’s to set, and a manager cannot raise them', async () => {
  await grant(['sign_in', 'manage']);
  eq((await call('/api/permissions/defaults', { as: 'user', method: 'PUT', body: { permissions: ['see_everyone'] } })).status, 403, 'a manager set the defaults');
  eq((await call('/api/settings', { as: 'user', method: 'PUT', body: { default_permissions: ['manage'] } })).status, 403, 'a manager raised the defaults through settings');
  for (const who of [USER, bare(USER)]) eq((await call(`/api/permissions/users/${who}`, { as: 'user', method: 'PUT', body: { permissions: ['manage', 'see_server'] } })).status, 403, `a manager promoted themselves (${who})`);
  eq(sql(`select count(*) from user_permissions where user_id like '%${bare(USER)}' and permissions like '%see_server%'`), '0', 'the promotion was kept all the same');
  eq((await call('/api/settings', { as: 'user', method: 'PUT', body: { allow_user_login: true } })).status, 403, 'a manager opened sign-in to everyone');
  // And what a manager *may* change still works.
  eq((await call('/api/settings', { as: 'user', method: 'PUT', body: { min_play_s: 3 } })).status, 200);
  await call('/api/settings', { method: 'PUT', body: { min_play_s: 0 } });
  await grant(['sign_in']);
});

// ---------------------------------------------------------------- images
section('Watched together');
const pairOf = (rows, a, b) => rows.find((p) => { const n = p.members.map((m) => m.user_name).sort(); return n[0] === [a, b].sort()[0] && n[1] === [a, b].sort()[1]; });
await check('every pair of an evening is a pair: three people on one episode are three pairs', async () => {
  const d = await ok('/api/stats/groups?days=30');
  for (const [a, b] of [['alex', 'maria'], ['alex', 'jonas'], ['maria', 'jonas'], ['priya', 'jonas'], ['sam', 'alex']]) assert(pairOf(d.pairs, a, b), `no pair ${a}+${b}: ${JSON.stringify(d.pairs.map((p) => p.members.map((m) => m.user_name)))}`);
  const am = pairOf(d.pairs, 'alex', 'maria');
  assert(am.sessions >= 2, 'alex and maria watched together twice');
  assert(am.together_s > 0 && am.last_at > 0 && am.top_title && am.top_title.name, `a pair says when and what: ${JSON.stringify(am)}`);
  assert(d.pairs.every((p) => p.members.length === 2), 'a pair is two people');
});
await check('the series is one entry per local day with time together and time alone, and the totals carry a share and the window before', async () => {
  const d = await ok('/api/stats/groups?days=30');
  eq(d.bucket, 'day'); eq(d.series.length, 30, 'one entry per day, gaps included');
  assert(d.series.every((x) => /^\d{4}-\d\d-\d\d$/.test(x.date) && x.together_s >= 0 && x.alone_s >= 0), 'every entry is a day with two non-negative numbers');
  assert(d.series.some((x) => x.together_s > 0), 'the seeded evenings are on the series');
  assert(d.totals.share > 0 && d.totals.share <= 1 && d.totals.watch_s >= d.totals.person_s, `share and watch: ${JSON.stringify(d.totals)}`);
  assert(d.previous && typeof d.previous.sessions === 'number', 'the window before is there for a window');
  eq((await ok('/api/stats/groups?days=0')).previous, null, 'all time has no window before');
  const people = d.people;
  assert(people.length >= 5 && people.every((p) => p.share >= 0 && p.share <= 1 && p.alone_s >= 0), `people and their shares: ${JSON.stringify(people).slice(0, 200)}`);
});
await check('a viewer who may only see themselves is answered their own pairs, and nobody else’s time alone', async () => {
  await grant(['sign_in']);
  const d = (await asUser('/api/stats/groups?days=30')).json;
  eq(d.pairs.length, 1, `sam has one companion: ${JSON.stringify(d.pairs.map((p) => p.members.map((m) => m.user_name)))}`);
  assert(pairOf(d.pairs, 'sam', 'alex'), 'and it is alex');
  eq(d.people.length, 1); eq(d.people[0].user_name, 'sam');
  const text = JSON.stringify(d);
  for (const other of ['priya', 'leo', 'jonas', 'maria']) {
    assert(!text.includes(other), `${other} is named in sam's answer`);
    // …nor told of by their id, however it is written: the 32 digits Jellyfin gave them are in it with its server or without.
    const id = sql(`select id from users where name = '${other}'`);
    assert(/^1:[0-9a-f]{32}$/.test(id) && !text.includes(bare(id)), `${other}'s id is in sam's answer`);
  }
  // The same search finds them in what somebody who sees everyone is answered: it is not blind.
  const everyone = JSON.stringify((await call('/api/stats/groups?days=30')).json);
  assert(['priya', 'leo'].some((n) => everyone.includes(sql(`select id from users where name = '${n}'`))), 'nobody but sam and alex watched together, so their absence above says nothing');
});

section('Playback insights');
await check('a title with enough plays says where people stop, measured and estimated counted apart', async () => {
  const d = await ok(`/api/items/${film}?days=0`);
  const ins = d.insights;
  assert(ins && Array.isArray(ins.curve), 'no curve on a film with plays');
  const plays = Number(sql(`select count(*) from playbacks where item_id='${film}' and active=0`));
  const measured = Number(sql(`select count(*) from playbacks where item_id='${film}' and active=0 and source='live' and position_s is not null`));
  eq(ins.plays, plays, 'plays'); eq(ins.measured, measured, 'measured'); eq(ins.estimated, plays - measured, 'estimated');
  const runtime = Number(sql(`select runtime_s from items where id='${film}'`));
  eq(ins.curve.length, Math.ceil(runtime / ins.bucket_s) + 1, 'one point per bucket edge');
  eq(ins.curve[0], 1, 'everyone is there at the start');
  assert(ins.curve.every((v, i) => i === 0 || v <= ins.curve[i - 1]), 'a curve of who is still watching never rises');
  const at = (sec) => ins.curve[Math.ceil(sec / ins.bucket_s)];
  assert(at(120) > at(300), `the cliff at four minutes is not on the curve (${at(120)} → ${at(300)})`);
  eq(ins.rewinds.length, ins.curve.length - 1, 'one rewind count per bucket'); eq(ins.subtitles.length, ins.curve.length - 1, 'one subtitle count per bucket');
});
await check('a title with fewer than three plays has no curve', async () => {
  const few = sql("select id from items where name='Quiet Reel' and type='Movie'");   // seeded with two plays
  assert(few, 'the quiet film is not in the seed');
  eq(Number(sql(`select count(*) from playbacks where item_id='${few}'`)), 2, 'two plays of it, and no more');
  eq((await ok(`/api/items/${few}?days=0`)).insights, null);
});
await check('rewinds land where they were seeded, and a skip ahead is not one', async () => {
  const ins = (await ok(`/api/items/${film}?days=0`)).insights;
  eq(ins.rewinds.reduce((a, b) => a + b, 0), 4, 'four rewinds were seeded, plus one skip ahead');
  eq(ins.rewinds[Math.floor(1265 / ins.bucket_s)], 4, 'all landing around 21 minutes');
  // A play's own timeline says where each seek came from, as a number beside the label.
  const pid = sql(`select p.id from playbacks p join playback_events e on e.playback_id = p.id where p.item_id='${film}' and e.kind='seek' and e.from_s > e.position_s limit 1`);
  const seek = (await ok(`/api/activity/${pid}`)).events.find((e) => e.kind === 'seek');
  assert(seek && typeof seek.from_s === 'number' && seek.from_s > seek.position_s, `the timeline does not carry the seek's origin: ${JSON.stringify(seek)}`);
});
await check('a subtitle turned off is not turned on', async () => {
  const ins = (await ok(`/api/items/${subbed}?days=0`)).insights;
  eq(ins.subtitles.reduce((a, b) => a + b, 0), 5, 'four early, one late; the play that only turned them off is not one');
  eq(ins.subtitles.slice(0, Math.ceil(300 / ins.bucket_s)).reduce((a, b) => a + b, 0), 4, 'four within five minutes');
});
await check('a file nobody gets thirty seconds into is listed with the apps that tried, whatever the minimum play length', async () => {
  const before = (await ok('/api/settings')).min_play_s;
  const r = await ok('/api/settings', { method: 'PUT', body: { min_play_s: 60 } });
  eq(r.min_play_s, 60);
  try {
    const rows = (await ok('/api/stats/files?days=0')).broken;
    const b = rows.find((x) => x.id === broken);
    assert(b, `Broken Reel is not listed: ${JSON.stringify(rows.map((x) => x.name))}`);
    eq(b.plays, 3); eq(b.users, 2); eq(b.longest_s, 12);
    eq([...b.clients].sort().join(','), 'Jellyfin Web,Kodi', 'which apps tried');
    assert(!rows.some((x) => x.id === film), 'a film people watch to the end is not broken');
  } finally { await ok('/api/settings', { method: 'PUT', body: { min_play_s: before } }); }
});
await check('the file lists say what they found and follow the window', async () => {
  const all = await ok('/api/stats/files?days=0');
  const rw = all.rewound.find((x) => x.id === film);
  assert(rw, 'Northern Static is not among the most rewound');
  eq(rw.rewinds, 4); assert(rw.per_play > 0, 'rewinds per play'); eq(rw.hot_s, 1260, 'the minute they cluster in');
  const sb = all.subtitled.find((x) => x.id === subbed);
  assert(sb, 'Paper Moons is not among the titles where subtitles go on');
  eq(sb.switched_on, 4, 'within ten minutes'); assert(sb.typical_s >= 150 && sb.typical_s <= 290, `typically at ${sb.typical_s}`);
  // Everything seeded happened on earlier evenings, so a window of today alone holds none of it.
  const none = await ok('/api/stats/files?days=1');
  assert(!none.broken.some((x) => bare(x.id) === bare(broken)), 'yesterday’s tries are outside a one-day window');
  eq(none.rewound.length, 0, 'nothing rewound today');
});
await check('a viewer who may only see themselves gets no file lists, and a curve of their own plays only', async () => {
  await grant(['sign_in']);
  const files = (await asUser('/api/stats/files?days=0')).json;
  eq(JSON.stringify(files), JSON.stringify({ broken: [], rewound: [], subtitled: [] }));
  const own = Number(sql(`select count(*) from playbacks where item_id='${film}' and user_id='${USER}' and active=0`));
  const ins = (await asUser(`/api/items/${film}?days=0`)).json.insights;
  if (own >= 3) eq(ins.plays, own, 'only their own plays'); else eq(ins, null, 'too few of their own plays for a curve');
});
await check('a show counts who started and who finished each episode', async () => {
  const d = await ok(`/api/items/${series}?days=0`);
  const eps = d.seasons.flatMap((sn) => sn.episodes);
  assert(eps.length, 'no episodes');
  for (const e of eps) { assert(e.users <= e.plays, `${e.name}: more viewers than plays`); assert(e.finished <= e.plays, `${e.name}: more finished than plays`); }
  assert(eps.some((e) => e.users > 0), 'nobody started anything');
});

await check('a title says the language it was made in, the show\'s before the episode\'s own, and the plays are split by it', async () => {
  const write = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 5000', process.env.QA_DB, q], { encoding: 'utf8' });
  const [ep, show] = sql("select i.id || '|' || i.series_id from playbacks p join items i on i.id = p.item_id where i.type = 'Episode' and p.audio_language = 'eng' and p.video_codec is not null and p.deleted_at is null and i.removed = 0 and i.series_id in (select id from items where removed = 0) limit 1").split('|');
  eq((await ok('/api/stats/playback?days=0')).original_audio, [], 'a library that names no original language says nothing');
  eq((await ok(`/api/items/${ep}?days=0`)).item.original_language, null, 'nor does a title');
  try {
    write(`update items set original_language = 'jpn' where id = '${show}'; update items set original_language = 'eng' where id = '${ep}'`);
    eq((await ok(`/api/items/${show}?days=0`)).item.original_language, 'jpn');
    eq((await ok(`/api/items/${ep}?days=0`)).item.original_language, 'jpn', 'the show\'s goes before the episode\'s');
    const heard = (l) => Number(sql(`select count(*) from visible_playbacks p left join items i on i.id = p.item_id where coalesce(p.series_id, i.series_id) = '${show}' and p.video_codec is not null and p.audio_language = '${l}'`));
    const split = Object.fromEntries((await ok('/api/stats/playback?days=0')).original_audio.map((r) => [r.name, r.plays]));
    assert(heard('eng') > 0, 'the fixture has no English play');
    eq(split.another, heard('eng'), 'in another language');
    eq(split.original ?? 0, heard('jpn'), 'in the original');
  } finally { write(`update items set original_language = null where id in ('${show}', '${ep}')`); }
});

section('Images');
await check('a title\'s theme song comes through FinStats as audio, and only a title\'s, for a session', async () => {
  const show = sql("select id from items where type = 'Series' and removed = 0 order by name limit 1");
  eq((await call(`/api/theme/item/${show}`, { as: null })).status, 401, 'no session');
  const r = await call(`/api/theme/item/${show}`, { raw: true });
  eq(r.status, 200, 'the show\'s theme');
  assert(/^audio\//.test(r.headers.get('content-type') || ''), `content-type ${r.headers.get('content-type')}`);
  assert(/private/.test(r.headers.get('cache-control') || ''), 'a theme song is cached publicly');
  eq((await call(`/api/theme/item/${movie}`, { as: 'user', raw: true })).status, 200, 'a film\'s, for a viewer');
  for (const bad of ['..%2f..%2fetc%2fpasswd', 'z'.repeat(32), `${movie}%00`]) eq((await call(`/api/theme/item/${bad}`)).status, 404, bad.slice(0, 20));
  // An id FinStats does not hold was asked of Jellyfin all the same, with a key that reaches every library.
  for (const as of ['admin', 'user']) eq((await call(`/api/theme/item/${'f'.repeat(32)}`, { as, raw: true })).status, 404, `an unknown id, ${as}`);
  await fetch(`${JF}/qa/themes?silent=${show}`);
  try { eq((await call(`/api/theme/item/${show}`)).status, 404, 'a title with no theme song'); }
  finally { await fetch(`${JF}/qa/themes`); }
});
await check('a theme song Jellyfin fails to give is a fault of its own, not a title without one, and comes again after', async () => {
  await fetch(`${JF}/qa/broken?on=1`);
  try { const r = await call(`/api/theme/item/${movie}`); eq(r.status, 502, r.text); assert(/Jellyfin/.test(r.text) && !/500|127\.0\.0\.1|http/.test(r.text), `what it says: ${r.text}`); }
  finally { await fetch(`${JF}/qa/broken`); }
  eq((await call(`/api/theme/item/${movie}`, { raw: true })).status, 200, 'and after');
});
{
  // The disk cache around every picture, on films nothing else here asks the pictures of, at a width nothing else uses.
  const films = sql("select id from items where type = 'Movie' and removed = 0 and image_tag is not null order by name desc limit 4").split('\n');
  const img = (id) => `/api/img/item/${id}?w=160`, dir = `${process.env.QA_DATA}/cache/img`;
  // A picture is kept under the id Jellyfin knows it by: the first server's files have the names they always had.
  const files = (id) => fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.includes(bare(id))).map((f) => `${dir}/${f}`) : [];
  const bytes = async (path, o = {}) => { const r = await call(path, { raw: true, ...o }); return { status: r.status, headers: r.headers, body: Buffer.from(await r.res.arrayBuffer()) }; };
  const asked = async (id) => (await (await fetch(`${JF}/qa/requests?since=0`)).json()).requests.filter((x) => String(x).includes(`/Items/${bare(id)}/Images/`)).length;
  const withArt = async (ids, fn) => {
    await fetch(`${JF}/qa/artwork`, { method: 'POST', body: JSON.stringify(ids.map((Id) => ({ Id }))) });
    for (const id of films) for (const f of files(id)) fs.rmSync(f);
    try { await fn(); } finally { await fetch(`${JF}/qa/broken`); await fetch(`${JF}/qa/artwork`, { method: 'POST', body: '[]' }); for (const id of films) for (const f of files(id)) fs.rmSync(f); }
  };
  // …and that name is held: found above by the 32 digits, it is `item-<Jellyfin's id>-primary-<width>`, with no server and no colon in it.
  const age = (id, days) => { const at = Date.now() / 1000 - days * 86400; const f = files(id); eq(f.length, 1, 'one file for the picture'); assert(path.basename(f[0]).startsWith(`item-${bare(id)}-primary-160`), `the picture is kept as ${path.basename(f[0])}`); fs.utimesSync(f[0], at, at); };
  await check('a poster from last week is shown while Jellyfin cannot give a new one; one never seen is a 502, and neither is asked for again at once', async () => {
    const [seen, fresh] = films;
    await withArt([seen, fresh], async () => {
      const first = await bytes(img(seen)); eq(first.status, 200); age(seen, 8);
      await fetch(`${JF}/qa/broken?on=1`);
      const n = await asked(seen), old = await bytes(img(seen)); eq(old.status, 200, 'the old poster'); assert(old.body.equals(first.body), 'another picture'); eq(await asked(seen), n + 1, 'a new one was asked for first');
      eq((await bytes(img(seen))).status, 200); eq(await asked(seen), n + 1, 'asked again within the half minute');
      const m = await asked(fresh), r = await call(img(fresh)); eq(r.status, 502, r.text); assert(/Jellyfin/.test(r.text) && !/500|127\.0\.0\.1|http/.test(r.text), `what it says: ${r.text}`);
      eq((await call(img(fresh))).status, 502); eq(await asked(fresh), m + 1, 'the one never seen asked again at once'); eq(files(fresh), [], 'a failure was kept as a picture');
    });
  });
  await check('a poster Jellyfin does not have is asked for once a day, and twenty pages that want one picture ask for it once', async () => {
    const [, , without, many] = films;
    await withArt([many], async () => {
      const n = await asked(without); for (let i = 0; i < 3; i++) eq((await call(img(without))).status, 404);
      eq(await asked(without), n + 1, 'a miss is remembered'); age(without, 2); eq((await call(img(without))).status, 404); eq(await asked(without), n + 2, 'and looked for again the day after');
      const m = await asked(many), got = await Promise.all(Array.from({ length: 20 }, () => bytes(img(many))));
      assert(got.every((r) => r.status === 200 && r.body.equals(got[0].body) && r.body.length > 0), 'not everybody got the picture'); eq(await asked(many), m + 1, 'asked Jellyfin more than once');
    });
  });
}
await check('/people lists everybody in the libraries, searched and paged on the server, and only what Jellyfin lets them see', async () => {
  const want = Number(sql("select count(distinct p.person_id) from item_people p join items i on i.id = p.item_id and i.removed = 0"));
  const all = await ok('/api/people');
  eq(all.total, want, 'everybody credited on a title still there');
  assert(all.items.length === Math.min(60, want), `a page of ${all.items.length}`);
  const sorted = all.items.map((p) => p.name.toLowerCase());
  eq(JSON.stringify(sorted), JSON.stringify([...sorted].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))), 'by name');
  const one = all.items[0];
  const found = await ok(`/api/people?q=${encodeURIComponent(one.name)}`);
  assert(found.items.some((p) => p.id === one.id), 'not found by their own name');
  const most = await ok('/api/people?sort=titles&dir=desc');
  assert(most.items.every((p, i, a) => !i || a[i - 1].titles >= p.titles), 'most titles first');
  const directors = await ok('/api/people?kind=Director');
  assert(directors.items.every((p) => p.is_director), 'somebody who directed nothing');
  eq((await call('/api/people', { as: null })).status, 401, 'no session');
  for (const bad of ['sort=x%3BDROP%20TABLE%20items', 'page=-5', 'page=99999999999', 'kind=%27--']) eq((await call(`/api/people?${bad}`)).status, 200, bad);
});
await check('fetching missing portraits is an administrator\'s job, and the only thing written to Jellyfin', async () => {
  const w = (q) => execFileSync('sqlite3', [process.env.QA_DB, q], { encoding: 'utf8' });
  const [a, b, c] = sql("select p.person_id from item_people p join items i on i.id = p.item_id and i.removed = 0 group by p.person_id order by count(*) desc, p.person_id limit 3").split('\n');
  assert(a && b && c, 'no people in the seed');
  w('DROP TABLE IF EXISTS qa_portraits; CREATE TABLE qa_portraits AS SELECT item_id, person_id, kind, has_image, image_tag FROM item_people;');
  w(`UPDATE item_people SET has_image = CASE WHEN person_id IN ('${a}', '${b}', '${c}') THEN 0 ELSE 1 END`);
  // The look for changes that brings the portraits back needs a library read behind it, as on any running install.
  w(`INSERT INTO settings(key, value) VALUES ('library_synced_at', strftime('%s','now') - 60) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  // a: the providers offer a picture. b: they offer none (the bug), but a search by name finds b with b's own id.
  // c: offered none, and the search finds only a namesake, whose picture must not be taken.
  await fetch(`${JF}/qa/portraits?none=${b},${c}&lost=${c}`);
  try {
    await keyGrant(['sign_in', 'manage', 'see_everyone']);
    try {
      eq((await call('/api/tasks/people_images/run', { as: 'user', method: 'POST' })).status, 403, 'a manager starts it');
      eq((await ok('/api/tasks', { as: 'user' })).tasks.find((t) => t.id === 'people_images').runnable, false, 'a manager is offered Run');
    } finally { await keyGrant(['sign_in']); }
    eq((await ok('/api/tasks')).tasks.find((t) => t.id === 'people_images').runnable, true, 'an administrator is not offered Run');
    const from = (await (await fetch(`${JF}/qa/requests`)).json()).total;
    eq((await call('/api/tasks/people_images/run', { method: 'POST' })).status, 202);
    const t = await waitForTask('people_images'); eq(t.state, 'ok', t.error);
    assert(/2\D+1\D+0/.test(t.message), `the summary: ${t.message}`);
    const asked = (await (await fetch(`${JF}/qa/requests?since=${from}`)).json()).requests.map(String);
    const writes = asked.filter((x) => !x.startsWith('GET ') && !x.startsWith('POST /Items/RemoteSearch/Person'));
    eq(writes.length, 2, `writes: ${writes.join(' | ')}`);
    assert(writes.every((x) => /^POST \/Items\/[0-9a-f]+\/RemoteImages\/Download\?/.test(x) && x.includes('Type=Primary')), `something but a portrait download: ${writes.join(' | ')}`);
    assert(writes.some((x) => x.startsWith(`POST /Items/${bare(a)}/RemoteImages/Download?`)), `${a}'s offered portrait was not downloaded`);
    assert(writes.some((x) => x.startsWith(`POST /Items/${bare(b)}/RemoteImages/Download?`) && x.includes(encodeURIComponent(`https://artworks.example/${bare(b)}.jpg`))), `${b}'s portrait, found by name with their own id, was not downloaded`);
    assert(!writes.some((x) => x.includes('namesake')), 'a namesake\'s picture was taken');
    eq(sql(`select count(*) from audit where kind = 'task_run' and target = 'people_images'`) >= '1', true, 'the run is audited');
    const sc = await waitForTask('sync_changes'); eq(sc.state, 'ok', sc.error);
    eq(sql(`select max(has_image) from item_people where person_id = '${a}'`), '1', `the downloaded portrait reaches FinStats (${sc.message})`);
    eq(sql(`select max(has_image) from item_people where person_id = '${b}'`), '1', 'the portrait found by name reaches FinStats');
    eq(sql(`select max(has_image) from item_people where person_id = '${c}'`), '0');
  } finally {
    await fetch(`${JF}/qa/portraits`);
    await fetch(`${JF}/qa/artwork`, { method: 'POST', body: '[]' });
    w('UPDATE item_people SET has_image = (SELECT q.has_image FROM qa_portraits q WHERE q.item_id = item_people.item_id AND q.person_id = item_people.person_id AND q.kind = item_people.kind), image_tag = (SELECT q.image_tag FROM qa_portraits q WHERE q.item_id = item_people.item_id AND q.person_id = item_people.person_id AND q.kind = item_people.kind); DROP TABLE qa_portraits;');
  }
});
await check('the image proxy needs a session and serves only ids that are ids', async () => {
  eq((await call(`/api/img/item/${movie}`, { as: null })).status, 401, 'no session');
  for (const bad of ['..%2f..%2f..%2fetc%2fpasswd', '..', '%2e%2e%2f%2e%2e%2fCargo.toml', 'z'.repeat(32), `${movie}%00.png`, `${movie}/../../x`, 'a'.repeat(5000)]) {
    const r = await call(`/api/img/item/${bad}`);
    assert(r.status === 404 || r.status === 405, `${bad.slice(0, 24)} → ${r.status}`);
    assert(!/SQLite format|\[package\]|fn main/.test(r.text), `${bad.slice(0, 24)} served a file`);
  }
  eq((await call(`/api/img/user/${'g'.repeat(32)}`)).status, 404, 'a 32-character non-id');
});
await check('a real poster comes back as an image, and the cache stays inside its own folder', async () => {
  const r = await call(`/api/img/item/${movie}?w=300`, { raw: true });
  eq(r.status, 200); assert(/^image\//.test(r.headers.get('content-type') || ''), `content-type ${r.headers.get('content-type')}`);
  assert(/private/.test(r.headers.get('cache-control') || ''), 'a poster is cached publicly');
  // Only the six sizes exist, however a caller asks: a width is never part of a file name unchecked.
  for (const w of [1, 7, 301, 99999, 2 ** 31]) await call(`/api/img/item/${movie}?w=${w}`);
  const names = execFileSync('ls', [`${process.env.QA_DATA}/cache/img`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  const mine = names.filter((n) => n.startsWith(`item-${bare(movie)}-primary-`));
  const widths = [...new Set(mine.map((n) => n.match(/-primary-(\d+)/)[1]))].sort((a, b) => a - b);
  // The film's pictures are found by the name they are kept under: were they kept under another, there would be none here
  // and every width of none is one of the six.
  eq(names.filter((n) => n.includes(bare(movie))).sort(), mine.slice().sort(), 'a picture of the film kept under another name than item-<Jellyfin’s id>-primary-…');
  assert(mine.length > 0 && widths.includes('1280') && widths.includes('64'), `the widths asked for are not on disk: ${widths.join(',') || 'no file at all'}`);
  assert(names.every((n) => !n.includes(':')), `a colon in a cache file's name: ${names.find((n) => n.includes(':'))}`);
  assert(widths.every((w) => ['64', '96', '160', '300', '480', '1280'].includes(w)), `widths on disk: ${widths.join(',')}`);
  assert(names.every((n) => !n.includes('/') && !n.includes('..')), 'a cache file escaped its folder');
});
await check('a poster is sent with its tag, and a browser that holds it is told it is still current', async () => {
  const r = await call(`/api/img/item/${movie}?w=300`, { raw: true });
  eq(r.status, 200);
  const etag = r.headers.get('etag');
  assert(etag, 'no ETag: a browser can only keep the poster for a week or ask for the whole of it');
  assert(/no-cache/.test(r.headers.get('cache-control') || ''), `cache-control ${r.headers.get('cache-control')}: a replaced poster would stay in the browser`);
  eq((await call(`/api/img/item/${movie}?w=300`, { raw: true, headers: { 'If-None-Match': etag } })).status, 304, 'the current poster sent again');
  eq((await call(`/api/img/item/${movie}?w=300`, { raw: true, headers: { 'If-None-Match': '"an-old-poster"' } })).status, 200, 'an old poster is replaced');
});
await check('a title edited in Jellyfin (its name, its cast, its poster) is shown once finstats has looked at what changed', async () => {
  const img = `/api/img/item/${movie}?w=300`;
  const lib = sql(`select library_id from items where id = '${movie}'`);
  const before = await call(img, { raw: true });
  eq(before.status, 200);
  const setArtwork = (items) => fetch(`${JF}/qa/artwork`, { method: 'POST', body: JSON.stringify(items) });
  const w = (q) => execFileSync('sqlite3', [process.env.QA_DB, q]);
  // The look writes the whole title as Jellyfin has it now, so what this check changes is put back afterwards.
  w(`DROP TABLE IF EXISTS qa_keep_item; DROP TABLE IF EXISTS qa_keep_people;
     CREATE TABLE qa_keep_item AS SELECT * FROM items WHERE id = '${movie}'; CREATE TABLE qa_keep_people AS SELECT * FROM item_people WHERE item_id = '${movie}';`);
  try {
    await setArtwork([{ Id: movie, ParentId: lib, Name: 'QA Renamed Film', Type: 'Movie', Overview: 'Edited in Jellyfin.',
      ImageTags: { Primary: 'qa0replaced0poster' }, People: [{ Id: 'b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0', Name: 'QA Director', Type: 'Director' }] }]);
    // The look starts where the last library read did; this instance's library came from an import.
    w(`INSERT INTO settings(key, value) VALUES ('library_synced_at', strftime('%s','now') - 60) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
    const from = (await (await fetch(`${JF}/qa/requests`)).json()).total;
    eq((await call('/api/tasks/sync_changes/run', { method: 'POST' })).status, 202);
    const t = await waitForTask('sync_changes');
    eq(t.state, 'ok', `the look failed: ${t.error}`);
    const asked = (await (await fetch(`${JF}/qa/requests?since=${from}`)).json()).requests;
    // The titles are looked at per library; people, who are in none, have a look of their own (the check below).
    const looks = asked.filter((q) => /^GET \/Items\?.*MinDateLastSaved=/.test(q) && !/IncludeItemTypes=Person/.test(q));
    assert(looks.length, `never asked what changed: ${asked.join(' | ').slice(0, 300)}`);
    assert(looks.every((q) => /ParentId=/.test(q) && /People/.test(q)), `a look that is not per library, or without the cast: ${looks[0]}`);
    eq(sql(`select name || '|' || overview || '|' || image_tag from items where id = '${movie}'`), 'QA Renamed Film|Edited in Jellyfin.|qa0replaced0poster');
    eq(sql(`select group_concat(name) from item_people where item_id = '${movie}'`), 'QA Director', 'the cast is Jellyfin\'s current one');
    eq(sql(`select group_concat(person_id) from item_people where item_id like '%${bare(movie)}'`), '1:b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0', 'the person Jellyfin named, kept with their server, on the title as finstats keeps it');
    eq(sql(`select group_concat(id || ' ' || library_id, ' | ') from items where id like '%${bare(movie)}'`), `${movie} ${lib}`, 'the edited title is still one title, in its library');
    const page = await ok(`/api/items/${movie}?days=0`);
    eq(page.item.name, 'QA Renamed Film', 'the title page shows the new name');
    const after = await call(img, { raw: true, headers: { 'If-None-Match': before.headers.get('etag') } });
    eq(after.status, 200, 'the browser was told its old poster is current');
    eq(after.headers.get('content-type'), 'image/png', 'the old poster was served from the cache');
    assert(after.headers.get('etag') !== before.headers.get('etag'), 'the same ETag for another picture');
  } finally {
    await setArtwork([]);
    w(`DELETE FROM items WHERE id = '${movie}'; INSERT INTO items SELECT * FROM qa_keep_item;
       DELETE FROM item_people WHERE item_id = '${movie}'; INSERT INTO item_people SELECT * FROM qa_keep_people;
       DROP TABLE qa_keep_item; DROP TABLE qa_keep_people;
       DELETE FROM settings WHERE key IN ('library_synced_at', 'changes_checked_at');`);
  }
});

await check('a portrait replaced in Jellyfin is shown once finstats has looked at what changed', async () => {
  // 2.0.6: a person is no title, so their portrait had no tag and was kept for a week; and replacing it re-saves the
  // person only, so a look at the titles never saw it.
  const person = sql("select person_id from item_people where has_image = 1 order by person_id limit 1");
  const img = `/api/img/item/${person}?w=160`;
  const setArtwork = (items) => fetch(`${JF}/qa/artwork`, { method: 'POST', body: JSON.stringify(items) });
  const w = (q) => execFileSync('sqlite3', [process.env.QA_DB, q]);
  w(`DROP TABLE IF EXISTS qa_keep_face; CREATE TABLE qa_keep_face AS SELECT item_id, kind, image_tag, has_image FROM item_people WHERE person_id = '${person}';`);
  try {
    await setArtwork([{ Id: person, Type: 'Person', Name: 'Somebody', ImageTags: { Primary: 'qa0new0face' } }]);
    w(`INSERT INTO settings(key, value) VALUES ('library_synced_at', strftime('%s','now') - 60) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
    const from = (await (await fetch(`${JF}/qa/requests`)).json()).total;
    eq((await call('/api/tasks/sync_changes/run', { method: 'POST' })).status, 202);
    const t = await waitForTask('sync_changes');
    eq(t.state, 'ok', `the look failed: ${t.error}`);
    assert(/1 portrait/.test(t.message || ''), `the task does not say a portrait changed: ${t.message}`);
    const asked = (await (await fetch(`${JF}/qa/requests?since=${from}`)).json()).requests;
    assert(asked.some((q) => /^GET \/Items\?.*IncludeItemTypes=Person.*MinDateLastSaved=|^GET \/Items\?.*MinDateLastSaved=.*IncludeItemTypes=Person/.test(q)), 'never asked which people changed');
    eq(sql(`select group_concat(distinct image_tag) from item_people where person_id = '${person}'`), 'qa0new0face', 'on every title they are in');
    const after = await call(img, { raw: true });
    eq(after.status, 200);
    eq(after.headers.get('content-type'), 'image/png', 'the old portrait was served from the cache');
    assert(after.headers.get('etag') && /no-cache/.test(after.headers.get('cache-control') || ''), 'a portrait the browser keeps for a week');
  } finally {
    await setArtwork([]);
    w(`UPDATE item_people SET image_tag = (SELECT k.image_tag FROM qa_keep_face k WHERE k.item_id = item_people.item_id AND k.kind = item_people.kind),
         has_image = (SELECT k.has_image FROM qa_keep_face k WHERE k.item_id = item_people.item_id AND k.kind = item_people.kind) WHERE person_id = '${person}';
       DROP TABLE qa_keep_face; DELETE FROM settings WHERE key IN ('library_synced_at', 'changes_checked_at');`);
  }
});

section('Scheduling');
const putTriggers = (id, triggers, opts = {}) => call(`/api/tasks/${id}/triggers`, { method: 'PUT', body: { triggers }, ...opts });
await check('every job says when it runs, and the ones nobody scheduled start from what the old settings said', async () => {
  const d = await ok('/api/tasks');
  assert(typeof d.time_zone === 'string' && d.time_zone, 'no time zone: a time of day would mean nothing');
  const t = (id) => d.tasks.find((x) => x.id === id);
  for (const x of d.tasks) { assert(typeof x.schedulable === 'boolean' && Array.isArray(x.triggers), `${x.id}: no schedule`); assert(x.can, `${x.id}: no rules`); }
  // Key order in a JSON object means nothing; the list's order does.
  const said = (x) => x.triggers.map((g) => [g.type, g.every_s ?? null, g.at_min ?? null, g.day ?? null, g.limit_s ?? null].join(':')).join(' ');
  eq(said(t('sync_libraries')), 'after_scan:::: interval:604800:::', 'following Jellyfin\'s scan, with the weekly safety net');
  eq(said(t('sync_changes')), 'interval:3600:::', 'changes are looked for every hour');
  eq(t('import').schedulable, false, 'an import needs a file'); eq(t('import').triggers.length, 0);
  eq(t('sync_libraries').custom, false);
  assert(t('sync_libraries').can.after_scan && !t('backup').can.after_scan, 'after the scan is for the library reads');
  assert(t('sync_libraries').can.limit && !t('backup').can.limit, 'a backup cannot be stopped half way');
  assert(!('geoip_download' in t('geoip')), 'a setting leaked into the task');
});
await check('a schedule is saved, shown with its next run, and a wrong one is refused on either route', async () => {
  try {
    const r = await putTriggers('backup', [{ type: 'daily', at_min: 180 }, { type: 'weekly', day: 0, at_min: 0 }]);
    eq(r.status, 200, r.text);
    const b = (await ok('/api/tasks')).tasks.find((x) => x.id === 'backup');
    eq(b.triggers.length, 2); eq(b.custom, true);
    assert(b.next_at > Date.now() / 1000 && b.next_at < Date.now() / 1000 + 86400 + 60, `next run ${b.next_at}`);
    const bad = [['import', [{ type: 'startup' }], 'an import'], ['backup', [{ type: 'after_scan' }], 'a backup after a scan'],
      ['backup', [{ type: 'daily', at_min: 1440 }], 'minute 1440'], ['backup', [{ type: 'daily', at_min: 0, limit_s: 3600 }], 'a limit on a backup'],
      ['sync_users', [{ type: 'interval', every_s: 60 }], 'every minute'], ['sync_users', [{ type: 'hourly' }], 'an unknown kind'],
      ['sync_users', [{ type: 'startup' }, { type: 'startup' }], 'the same twice']];
    for (const [id, triggers, why] of bad) { const x = await putTriggers(id, triggers); eq(x.status, 400, `${why} → ${x.status}`); }
    eq((await putTriggers('nonsense', [])).status, 404, 'an unknown job');
    eq((await putTriggers('backup', [], { as: 'user' })).status, 403, 'somebody who may not manage');
    eq((await putTriggers('backup', [], { origin: 'https://evil.example' })).status, 403, 'cross-site');
    eq((await call('/api/settings', { method: 'PUT', body: { schedules: { import: [{ type: 'startup' }] } } })).status, 400, 'the settings route takes the same rule');
    const log = await ok('/api/audit?kind=task_schedule_changed');
    assert(log.rows.some((x) => x.target === 'backup'), 'a schedule changed without a trace');
    // Back to the defaults: what the old settings said.
    eq((await call('/api/tasks/backup/triggers', { method: 'DELETE' })).status, 200);
    const again = (await ok('/api/tasks')).tasks.find((x) => x.id === 'backup');
    eq(again.custom, false);
  } finally { await call('/api/tasks/backup/triggers', { method: 'DELETE' }); }
});
await check('Backups tells its next run from the backup task\'s schedule', async () => {
  try {
    eq((await putTriggers('backup', [{ type: 'daily', at_min: 180 }])).status, 200);
    const [b, t] = [await ok('/api/backups'), (await ok('/api/tasks')).tasks.find((x) => x.id === 'backup')];
    eq(b.scheduled, true); eq(b.next_at, t.next_at, 'two answers to one question');
    eq((await putTriggers('backup', [])).status, 200);
    const off = await ok('/api/backups');
    eq(off.scheduled, false); eq(off.next_at, null);
    assert(!('every_d' in off), 'the old setting is still answered');
  } finally { await call('/api/tasks/backup/triggers', { method: 'DELETE' }); }
});
await check('no trigger at all is a job that only runs by hand, and it can still be run', async () => {
  try {
    eq((await putTriggers('sync_users', [])).status, 200);
    const u = (await ok('/api/tasks')).tasks.find((x) => x.id === 'sync_users');
    eq(u.triggers.length, 0); eq(u.next_at, null);
    eq((await call('/api/tasks/sync_users/run', { method: 'POST' })).status, 202);
    eq((await waitForTask('sync_users')).state, 'ok');
  } finally { await call('/api/tasks/sync_users/triggers', { method: 'DELETE' }); }
});
await check('a finished run is kept for the next start', async () => {
  eq((await call('/api/tasks/sync_users/run', { method: 'POST' })).status, 202);
  const t = await waitForTask('sync_users');
  let kept = '';
  for (let i = 0; i < 90 && !kept; i++) { kept = sql(`select state || '|' || finished_at from task_runs where task = 'sync_users'`); if (kept && Number(kept.split('|')[1]) >= t.finished_at) break; kept = ''; await new Promise((r) => setTimeout(r, 1000)); }
  eq(kept, `ok|${t.finished_at}`, 'the run was not kept');
});

// ---------------------------------------------------------------- marking episodes seen
section('Marking episodes seen');
await check('a mark belongs to whoever made it, and nothing else can be marked', async () => {
  const ep = sql(`select id from items where type='Episode' and path is not null order by id limit 1`);
  eq((await call('/api/me/seen', { as: 'user', method: 'POST', body: { item_ids: [ep], seen: true } })).json.changed, 1);
  eq(sql(`select user_id from manual_seen where item_id = '${ep}'`), USER, 'the mark landed on the wrong person');
  // Asked for again, nothing doubles; asked to unmark, it goes.
  eq((await call('/api/me/seen', { as: 'user', method: 'POST', body: { item_ids: [ep], seen: true } })).json.changed, 0);
  eq((await call('/api/me/seen', { as: 'user', method: 'POST', body: { item_ids: [ep], seen: false } })).json.changed, 1);
  eq(Number(sql(`select count(*) from manual_seen where item_id = '${ep}'`)), 0);
});
await check('only episodes, only ids, and only a listful at a time', async () => {
  eq((await call('/api/me/seen', { as: 'user', method: 'POST', body: { item_ids: [movie], seen: true } })).json.changed, 0, 'a film was marked as a seen episode');
  for (const body of [{ item_ids: [], seen: true }, { item_ids: ['not-an-id'], seen: true }, { item_ids: ['../../etc/passwd'], seen: true },
    { item_ids: Array.from({ length: 5001 }, () => movie), seen: true }, { item_ids: [movie] }, { seen: true }])
    assert((await call('/api/me/seen', { as: 'user', method: 'POST', body })).status >= 400, `accepted ${JSON.stringify(body).slice(0, 60)}`);
  eq((await call('/api/me/seen', { as: null, method: 'POST', body: { item_ids: [movie], seen: true } })).status, 401);
});

// ---------------------------------------------------------------- the watchlist
section('Watchlist');
const wl = (path, opts = {}) => call('/api/me/watchlist' + path, { as: 'user', ...opts });
await check('a title goes on your own list once, comes off again, and nobody else can take it off', async () => {
  const made = await wl('', { method: 'POST', body: { item_id: movie } });
  eq(made.status, 201, made.text);
  assert(Number.isInteger(made.json.id) && made.json.created === true, made.text);
  const again = await wl('', { method: 'POST', body: { item_id: movie } });
  eq([again.status, again.json.id, again.json.created], [200, made.json.id, false], 'adding it twice');
  const keys = (await wl('/keys')).json.entries;
  assert(keys.some((k) => k.id === made.json.id && k.item_ids.includes(movie)), JSON.stringify(keys).slice(0, 300));
  eq(sql(`select user_id from watchlist where id = ${made.json.id}`), USER, 'it landed on the wrong person');
  eq((await call(`/api/me/watchlist/${made.json.id}`, { method: 'DELETE' })).status, 404, 'an administrator removed somebody else’s entry');
  eq((await wl(`/${made.json.id}`, { method: 'DELETE' })).status, 200);
  eq((await wl(`/${made.json.id}`, { method: 'DELETE' })).status, 404, 'removed twice');
});
await check('nobody reads another person’s list, whatever they ask for or are allowed', async () => {
  const mine = await wl('', { method: 'POST', body: { item_id: series } });
  assert(Number.isInteger(mine.json && mine.json.id), `the viewer’s entry was not made, so nobody could be shown it: ${mine.status} ${mine.text}`);
  assert((await wl('/keys')).json.entries.some((k) => k.id === mine.json.id), 'the viewer does not see their own entry, so its absence elsewhere says nothing');
  for (const q of ['', `?user_id=${USER}`, `?user_id=${bare(USER)}`]) {
    const r = await call('/api/me/watchlist/keys' + q);   // an administrator, with every permission
    eq(r.status, 200, r.text);
    assert(!r.json.entries.some((k) => k.id === mine.json.id), `an administrator saw the viewer’s entry (${q || 'no query'})`);
  }
  await wl(`/${mine.json.id}`, { method: 'DELETE' });
});
await check('the list says what is true of each title now, and is read by its owner alone', async () => {
  const played = sql(`select item_id from playbacks p join items i on i.id = p.item_id where p.user_id = '${USER}' and i.type = 'Movie' and i.removed = 0 and p.position_s * 1.0 / p.runtime_s >= 0.8 limit 1`);
  const fresh = sql(`select id from items i where type = 'Movie' and removed = 0 and not exists (select 1 from playbacks p where p.item_id = i.id and p.user_id = '${USER}')
                     and not exists (select 1 from user_items u where u.item_id = i.id and u.user_id = '${USER}' and u.played = 1) order by id limit 1`);
  const a = (await wl('', { method: 'POST', body: { item_id: played } })).json.id;
  const b = (await wl('', { method: 'POST', body: { item_id: fresh } })).json.id;
  const c = (await wl('', { method: 'POST', body: { kind: 'Movie', tmdb_id: 9900017, title: 'Nowhere Yet', year: 2027 } })).json.id;
  try {
    const r = await wl('');
    eq(r.status, 200, r.text);
    eq(r.json.user.id, USER);
    const by = Object.fromEntries(r.json.entries.map((e) => [e.id, e]));
    eq([by[a].state, by[b].state, by[c].state], ['watched', 'on_server', 'not_on_server']);
    eq(r.json.entries.map((e) => e.id).slice(0, 3), [c, b, a], 'newest first');
    eq([by[b].item_id, by[c].item_id, by[c].poster], [fresh, null, null]);
    for (const who of [USER, bare(USER)]) {
      const admin = await call('/api/me/watchlist?user_id=' + who);
      assert(!admin.json.entries.some((e) => [a, b, c].includes(e.id)) && admin.json.user.id === ADMIN, `an administrator read the viewer’s list (asked as ${who})`);
    }
  } finally { for (const id of [a, b, c]) await wl(`/${id}`, { method: 'DELETE' }); }
});
await check('a waiting entry is attached by the next look at the library, and one on the calendar says when it comes', async () => {
  const w = (q) => execFileSync('sqlite3', [process.env.QA_DB, q]);
  const [lowTvdb, lowItem] = sql("select tvdb_id || '|' || item_id from upcoming where series_title = 'Low Orbit' and item_id is not null limit 1").split('|');
  const paperTvdb = sql("select tvdb_id from upcoming where series_title = 'Paper Lanterns' limit 1");
  assert(lowTvdb && lowItem && paperTvdb, 'the calendar was not read before this section');
  // Written straight into the table: an entry added while the show was not in the library yet.
  w(`INSERT INTO watchlist(user_id, kind, tvdb_id, title, added_at) VALUES ('${USER}', 'Series', '${lowTvdb}', 'Low Orbit', 7)`);
  const waiting = Number(sql(`select id from watchlist where user_id = '${USER}' and title = 'Low Orbit'`));
  const paper = (await wl('', { method: 'POST', body: { kind: 'Series', tvdb_id: Number(paperTvdb), title: 'Paper Lanterns' } })).json.id;
  try {
    // This stage's pretend Jellyfin lists no libraries (the library was seeded), so a full read would halt on purpose;
    // the metadata look ends the same way a library read does, and is what attaches it here. It starts where the last
    // library read did, and this instance's library was seeded rather than read.
    w(`INSERT INTO settings(key, value) VALUES ('library_synced_at', strftime('%s','now') - 60) ON CONFLICT(key) DO NOTHING`);
    eq((await call('/api/tasks/sync_changes/run', { method: 'POST' })).status, 202);
    eq((await waitForTask('sync_changes', 60000)).state, 'ok');
    eq(sql(`select item_id from watchlist where id = ${waiting}`), lowItem, 'the look at the library did not attach it');
    const e = (await wl('')).json.entries.find((x) => x.id === paper);
    eq(e.state, 'coming_up');
    assert(/^\d{4}-\d\d-\d\d$/.test(e.next.day) && e.poster && e.poster.service_id, JSON.stringify(e));
    eq((await call(`/api/img/arr/${e.poster.service_id}/${e.poster.media_id}?w=96`, { as: 'user', raw: true })).status, 200, 'its poster is served');
  } finally { for (const id of [waiting, paper]) await wl(`/${id}`, { method: 'DELETE' }); }
});
await check('what arrived for somebody’s watchlist is in their own notification history and nobody else’s, an administrator’s included', async () => {
  const w = (q) => execFileSync('sqlite3', [process.env.QA_DB, q]);
  await keyGrant(['sign_in', 'notify']);
  w(`INSERT INTO notify_targets(id, kind, name, url, secret, owner_id, events, min_severity, created_at) VALUES (9901, 'webhook', 'QA sam phone', '${SINK}/hook', '', '${USER}', '["watchlist_available"]', 'info', 1);
     INSERT INTO notify_events(id, kind, severity, at, created_at, dedupe, user_id, user_name, title, body, data, private, historic)
       VALUES (9901, 'watchlist_available', 'info', strftime('%s','now'), strftime('%s','now'), 'qa-watchlist-9901', '${USER}', 'sam', 'Now on the server: QA Film', 'x', '[]', '[]', 0);
     INSERT INTO notify_deliveries(event_id, target_id, state, attempts, next_at, sent_at) VALUES (9901, 9901, 'sent', 1, 0, strftime('%s','now'));`);
  try {
    const admin = (await ok('/api/notifications/history?limit=200')).events;
    assert(!admin.some((e) => e.id === 9901), 'an administrator read what arrived for the viewer’s watchlist');
    const own = (await ok('/api/notifications/history?limit=200', { as: 'user' })).events;
    assert(own.some((e) => e.id === 9901 && e.kind === 'watchlist_available'), 'the viewer does not see their own');
    const kinds = (await ok('/api/notifications', { as: 'user' })).catalogue.events;
    eq(kinds.filter((k) => k.own_only).map((k) => k.key), ['watchlist_available']);
  } finally {
    w('DELETE FROM notify_deliveries WHERE event_id = 9901; DELETE FROM notify_events WHERE id = 9901; DELETE FROM notify_targets WHERE id = 9901;');
    await keyGrant(['sign_in']);
  }
});
await check('a full key uses your list; a calendar key opens none of it', async () => {
  const full = (await mint('qa watchlist', { as: 'user' })).json;
  const cal = (await mint('qa watchlist cal', { as: 'user', permissions: ['calendar:read'] })).json;
  const by = (key) => ({ as: null, headers: { Authorization: 'Bearer ' + key }, origin: false });
  try {
    eq((await call('/api/me/watchlist/keys', by(full.key))).status, 200);
    eq((await call('/api/me/watchlist/keys', by(cal.key))).status, 403, 'read with a calendar key');
    eq((await call('/api/me/watchlist', by(cal.key))).status, 403, 'the list with a calendar key');
    eq((await call('/api/me/watchlist', by(full.key))).status, 200);
    eq((await call('/api/me/watchlist', { ...by(cal.key), method: 'POST', body: { item_id: movie } })).status, 403, 'written with a calendar key');
    eq(Number(sql(`select count(*) from watchlist where user_id like '%${bare(USER)}'`)), 0);
  } finally {
    for (const k of [full, cal]) await call(`/api/keys/${k.id}`, { as: 'user', method: 'DELETE' });
  }
});
await check('only films and shows; a title not in the library is kept by its ids', async () => {
  const ep = sql(`select id from items where type='Episode' order by id limit 1`);
  eq((await wl('', { method: 'POST', body: { item_id: ep } })).status, 404, 'an episode');
  eq((await wl('', { method: 'POST', body: { item_id: 'f'.repeat(32) } })).status, 404, 'an id nobody has');
  for (const body of [{}, { kind: 'Movie', title: 'No ids' }, { kind: 'Movie', tmdb_id: 'abc', title: 'x' }, { kind: 'Episode', tmdb_id: 1, title: 'x' },
    { kind: 'Movie', tmdb_id: 1, title: '' }, { kind: 'Movie', imdb_id: '12345', title: 'x' }, { kind: 'Movie', tmdb_id: 1, title: 'x', year: 99999 }]) {
    const r = await wl('', { method: 'POST', body });
    eq(r.status, 400, `accepted ${JSON.stringify(body)}`);
    assert(r.json && typeof r.json.error === 'string', 'a refusal says why');
  }
  // Numbers as well as strings: that is how Upcoming hands them over.
  const r = await wl('', { method: 'POST', body: { kind: 'Series', tvdb_id: 380002, title: 'Nightfall Bay', year: 2026 } });
  eq(r.status, 201, r.text);
  const k = (await wl('/keys')).json.entries.find((e) => e.id === r.json.id);
  eq([k.kind, k.tvdb_id, k.item_ids], ['Series', '380002', []]);
  await wl(`/${r.json.id}`, { method: 'DELETE' });
});
await check('a full list (every title in the library and the rest not here yet) answers inside the budget', async () => {
  const w = (q) => execFileSync('sqlite3', [process.env.QA_DB, q]);
  w(`INSERT INTO watchlist(user_id, kind, item_id, title, year, added_at) SELECT '${ADMIN}', type, id, name, production_year, 5 FROM items WHERE type IN ('Movie', 'Series');
     WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000 - (SELECT COUNT(*) FROM watchlist WHERE user_id = '${ADMIN}'))
     INSERT INTO watchlist(user_id, kind, tmdb_id, tvdb_id, title, added_at) SELECT '${ADMIN}', CASE i % 2 WHEN 0 THEN 'Movie' ELSE 'Series' END, CAST(8000000 + i AS TEXT), CAST(8000000 + i AS TEXT), 'Filler', 4 FROM n`);
  try {
    const ms = [];
    let n = 0;
    for (let i = 0; i < 7; i++) { const r = await call('/api/me/watchlist'); eq(r.status, 200); n = r.json.entries.length; ms.push(r.ms); }
    eq(n, 1000);
    ms.sort((a, b) => a - b);
    assert(ms[3] < 150, `median ${ms[3].toFixed(0)} ms for a full list`);
    return `median ${ms[3].toFixed(0)} ms for 1,000 entries`;
  } finally { w(`DELETE FROM watchlist WHERE user_id = '${ADMIN}'`); }
});
await check('a list stops at a thousand titles, and says so', async () => {
  const w = (q) => execFileSync('sqlite3', [process.env.QA_DB, q]);
  w(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000)
     INSERT INTO watchlist(user_id, kind, tmdb_id, title, added_at) SELECT '${USER}', 'Movie', CAST(9000000 + i AS TEXT), 'Filler', 1 FROM n`);
  try {
    const r = await wl('', { method: 'POST', body: { item_id: movie } });
    eq(r.status, 400, r.text);
    assert(/1,000/.test(r.json.error), r.json.error);
  } finally { w(`DELETE FROM watchlist WHERE user_id = '${USER}' AND title = 'Filler'`); }
});

// ---------------------------------------------------------------- every write, from outside
section('Every write, tried from outside');
// One row per write the API has. `body` only needs to be shaped enough to get past deserialising.
const WRITES = [
  ['POST', '/api/auth/logout', {}],
  ['POST', '/api/me/seen', { item_ids: [movie], seen: true }],
  ['POST', '/api/me/watchlist', { item_id: movie }],
  ['DELETE', '/api/me/watchlist/1', undefined],
  ['POST', '/api/security/alerts/resolve-all', {}],
  ['POST', '/api/security/alerts/1/resolve', {}],
  ['POST', '/api/security/alerts/1/reopen', {}],
  ['POST', '/api/security/database', {}],
  ['POST', '/api/notifications/targets', { kind: 'webhook', url: 'https://example.com/x' }],
  ['PUT', '/api/notifications/targets/1', { name: 'x' }],
  ['DELETE', '/api/notifications/targets/1', undefined],
  ['POST', '/api/notifications/targets/1/test', {}],
  ['PUT', '/api/settings', { min_play_s: 5 }],
  ['POST', '/api/settings/public-ip', {}],
  ['PUT', '/api/permissions/defaults', { permissions: [] }],
  ['PUT', `/api/permissions/users/${USER}`, { permissions: ['sign_in'] }],
  ['POST', '/api/services', { kind: 'sonarr', name: 'x', url: 'http://127.0.0.1:1', secret: 'x' }],
  ['POST', '/api/services/test', { kind: 'sonarr', url: 'http://127.0.0.1:1', secret: 'x' }],
  ['PUT', '/api/services/1', { name: 'x' }],
  ['DELETE', '/api/services/1', undefined],
  ['POST', '/api/tasks/sync_users/run', {}],
  ['POST', '/api/import/jellystat', undefined],
  ['POST', '/api/import/streamystats', undefined],
  ['POST', '/api/import/tautulli', undefined],
  ['DELETE', '/api/import/tautulli', undefined],
  ['POST', '/api/import/tautulli/run', { wires: [] }],
  ['POST', '/api/import/tautulli/misplaced', { trash: false }],
  ['POST', '/api/library/locate', { from: 'x', to: 'y' }],
  ['POST', '/api/backups', {}],
  ['POST', '/api/backups/restore', undefined],
  ['POST', '/api/backups/x.jsonl.gz/restore', {}],
  ['PUT', '/api/backups/x.jsonl.gz', { deleted: true }],
  ['PUT', `/api/activity/${playOfAdmin}`, { deleted: true }],
  ['PUT', '/api/me/public-profile', { published: false }],
  ['POST', '/api/me/public-profile/reset', {}],
  ['DELETE', `/api/public-profiles/${USER}`, undefined],
];
await check(`a write carrying another site’s Origin is refused, whoever is signed in (${WRITES.length} writes)`, async () => {
  const through = [];
  for (const [method, path, body] of WRITES) {
    const r = await call(path, { method, body, origin: 'https://evil.example' });
    if (r.status !== 403 || !/cross-site/i.test(String(r.json && r.json.error))) through.push(`${method} ${path} → ${r.status}`);
  }
  assert(!through.length, through.join('\n'));
  return `${WRITES.length} checked`;
});
await check('…and without a session none of them gets anywhere either', async () => {
  const through = [];
  for (const [method, path, body] of WRITES) {
    if (path === '/api/auth/logout') continue;                      // signing out with no session is a no-op, by design
    const r = await call(path, { as: null, method, body });
    if (r.status !== 401) through.push(`${method} ${path} → ${r.status}`);
  }
  assert(!through.length, through.join('\n'));
});
await check('a write asked for with the wrong verb is 405, not 404 and never 200', async () => {
  for (const [path, method] of [['/api/auth/login', 'GET'], ['/api/setup', 'GET'], ['/api/backups/restore', 'GET'], ['/api/me/seen', 'GET'],
    ['/api/settings', 'DELETE'], ['/api/summary', 'POST'], ['/api/activity', 'PUT'], ['/api/tasks/sync_users/run', 'GET']]) {
    const r = await call(path, { method });
    eq(r.status, 405, `${method} ${path}`);
  }
});
await check('a body that is not what the endpoint expects is a 4xx with words, never a 500', async () => {
  const bad = [];
  for (const [method, path] of [['PUT', '/api/settings'], ['POST', '/api/me/seen'], ['POST', '/api/me/watchlist'], ['POST', '/api/notifications/targets'],
    ['POST', '/api/services'], ['PUT', '/api/permissions/defaults'], ['POST', '/api/auth/login']]) {
    for (const raw of ['', 'not json', '[]', '"a string"', '{"__proto__":{"is_admin":true}}', '{'.repeat(2000) + '}'.repeat(2000), '{"a":' + '1'.repeat(400) + '}']) {
      const r = await call(path, { method, body: new TextEncoder().encode(raw), headers: { 'Content-Type': 'application/json' } });
      if (r.status >= 500) bad.push(`${method} ${path} ${raw.slice(0, 20)} → ${r.status}`);
    }
  }
  assert(!bad.length, bad.join('\n'));
  // Nothing about the inside of finstats comes back in an error: no SQL, no paths, no panic text.
  const msg = (await call('/api/settings', { method: 'PUT', body: { min_play_s: 'lots' } })).text;
  assert(!/SELECT |INSERT |rusqlite|panicked|\/home\/|src\/[a-z_]+\.rs/i.test(msg), msg.slice(0, 200));
});
await check('every setting is held to its range, at both ends, and a refusal changes nothing', async () => {
  const before = await ok('/api/settings');
  const BOUNDS = [['backup_every_d', 0, 365], ['backup_keep', 1, 100], ['travel_speed_kmh', 100, 5000], ['travel_min_km', 50, 5000],
    ['active_interval_s', 1, 60], ['idle_interval_s', 1, 60], ['sync_interval_h', 1, 168], ['merge_window_s', 0, 3600],
    ['group_window_s', 5, 600], ['min_play_s', 0, 3600]];
  const wrong = [];
  for (const [key, lo, hi] of BOUNDS) {
    for (const v of [lo - 1, hi + 1]) if ((await call('/api/settings', { method: 'PUT', body: { [key]: v } })).status !== 400) wrong.push(`${key}=${v} was accepted`);
    for (const v of [lo, hi]) if ((await call('/api/settings', { method: 'PUT', body: { [key]: v } })).status !== 200) wrong.push(`${key}=${v} was refused`);
  }
  for (const body of [{ public_url: 'javascript:alert(1)' }, { public_url: 'ftp://x.example' }, { public_url: 'x'.repeat(400) },
    { home_addresses: ['192.168.1.300'] }, { home_addresses: Array.from({ length: 51 }, (_, i) => `192.168.1.${i}`) }, { default_permissions: ['is_admin'] }])
    if ((await call('/api/settings', { method: 'PUT', body })).status !== 400) wrong.push(`${JSON.stringify(body).slice(0, 50)} was accepted`);
  assert(!wrong.length, wrong.join('\n'));
  // Put back exactly what was there, and prove nothing else moved with it.
  const restore = Object.fromEntries(BOUNDS.map(([k]) => [k, before[k]]));
  eq((await call('/api/settings', { method: 'PUT', body: restore })).status, 200);
  const after = await ok('/api/settings');
  eq(Object.fromEntries(BOUNDS.map(([k]) => [k, after[k]])), restore, 'the settings did not come back');
  return `${BOUNDS.length} settings × 4 ends`;
});

// ---------------------------------------------------------------- a backup file is not a way in
section('A restored file writes only what a backup may hold');
await check('a made-up backup cannot reach a table of its own choosing', async () => {
  const before = {
    sessions: sql('select count(*) from sessions'),
    users: sql("select group_concat(id || ':' || is_admin) from users order by id"),
    settings: sql("select value from settings where key='jellyfin_api_key'"),
    items: sql('select count(*) from items'),
  };
  const lines = [
    JSON.stringify({ finstats_backup: 1, version: '1.0.0', counts: {} }),
    // A session, so the file could sign its writer in.
    // (A file that says it is of the first kind was written before 2.5.0: its ids are Jellyfin's own, with no server.)
    JSON.stringify({ t: 'sessions', r: { token_hash: 'a'.repeat(64), user_id: bare(ADMIN), user_name: 'alex', is_admin: 1, created_at: 1, expires_at: 9999999999 } }),
    // An administrator, so the file could promote somebody: by the id an old file has, and by the one finstats keeps.
    JSON.stringify({ t: 'users', r: { id: bare(USER), name: 'sam', is_admin: 1, updated_at: 1 } }),
    JSON.stringify({ t: 'users', r: { id: USER, name: 'sam', is_admin: 1, updated_at: 1 } }),
    // The Jellyfin key, so the file could point finstats elsewhere.
    JSON.stringify({ t: 'settings', r: { key: 'jellyfin_api_key', value: 'stolen' } }),
    // A table name that is really a statement, and a column name that is really one.
    JSON.stringify({ t: 'playbacks; DROP TABLE items;--', r: { user_id: bare(USER) } }),
    // A play of a sane date: a restore leaves out anything before 1990 or past tomorrow, which is not what this is about.
    JSON.stringify({ t: 'playbacks', r: { source: 'qa-hostile', source_id: 'qa-hostile-1', active: 1, user_id: bare(USER), user_name: 'sam', item_id: bare(movie),
      item_name: 'Hostile', item_type: 'Movie', started_at: Math.floor(Date.now() / 1000) - 86400, ended_at: Math.floor(Date.now() / 1000) - 86399, duration_s: 1, paused_s: 0, pause_count: 0, seek_count: 0,
      'x); DROP TABLE items;--': 1, is_admin: 1 } }),
    JSON.stringify({ t: 'manual_seen', r: { user_id: bare(USER), item_id: bare(movie), created_at: 1, is_admin: 1 } }),
    // Something a list cannot hold: an episode, and an entry that names no title at all.
    JSON.stringify({ t: 'watchlist', r: { id: 1, user_id: bare(USER), kind: 'Episode', tmdb_id: '1', title: 'Pilot', added_at: 1 } }),
    JSON.stringify({ t: 'watchlist', r: { id: 2, user_id: bare(USER), kind: 'Movie', title: 'Nothing', added_at: 1 } }),
  ].join('\n') + '\n';
  const gz = zlib.gzipSync(Buffer.from(lines));
  eq((await call('/api/backups/restore?settings=true', { method: 'POST', body: new Uint8Array(gz) })).status, 202);
  const t = await waitForTask('restore');
  eq(t.state, 'ok', t.error);                     // it is read to the end: nothing in it is a reason to stop
  eq(t.result.plays_imported, 1, 'the one row a backup may hold was not the one that landed');
  eq(sql('select count(*) from sessions'), before.sessions, 'the file added a session');
  eq(sql("select group_concat(id || ':' || is_admin) from users order by id"), before.users, 'the file changed who is an administrator');
  eq(sql("select value from settings where key='jellyfin_api_key'"), before.settings, 'the file changed the Jellyfin key');
  eq(sql('select count(*) from items'), before.items, 'the library is gone');
  eq(sql(`select count(*) from watchlist where user_id like '%${bare(USER)}'`), '0', 'a watchlist entry no list can hold was restored');
  eq(sql("select count(*) from sqlite_master where name like '%DROP%'"), '0');
  assert(Number(sql('select count(*) from playbacks')) > 3000, 'the plays are still there');
  // The column that was really a statement was dropped, and the row it rode in on is otherwise ordinary.
  eq(Number(sql("select count(*) from playbacks where source_id = 'qa-hostile-1'")), 1);
  // …and it is his play of that film: an old file's ids were given their server on the way in, as an update gives them.
  eq(sql("select user_id || ' ' || item_id from playbacks where source_id = 'qa-hostile-1'"), `${USER} ${movie}`, 'an old backup’s play is not kept under the ids finstats keeps');
  eq(sql(`select group_concat(user_id || ' ' || item_id) from manual_seen where user_id like '%${bare(USER)}' and item_id like '%${bare(movie)}'`), `${USER} ${movie}`, 'an old backup’s mark is not kept once, under the ids finstats keeps');
  execFileSync('sqlite3', [process.env.QA_DB, `DELETE FROM manual_seen WHERE user_id = '${USER}' AND item_id = '${movie}' AND created_at = 1`]);
});
await check('a backup of today’s kind whose ids are not of a server finstats follows is refused whole: nothing of it is restored', async () => {
  // A file that says it is of the second kind says its ids carry their server. One that then names somebody with no server,
  // or with a server finstats does not follow, was restored as written: history kept under an id nobody has. It is refused
  // before anything is written, the rows beside the bad one included.
  const now = Math.floor(Date.now() / 1000);
  const play = (n, user, item) => JSON.stringify({ t: 'playbacks', r: { source: 'qa-format', source_id: `qa-format-${n}`, active: 0, user_id: user, user_name: 'sam', item_id: item, item_name: 'Odd backup', item_type: 'Movie',
    started_at: now - 86400 * (n + 2), ended_at: now - 86400 * (n + 2) + 600, duration_s: 600, paused_s: 0, pause_count: 0, seek_count: 0 } });
  const good = play(0, USER, movie);
  const files = {
    'a play of somebody with no server': [good, play(1, bare(USER), movie)],
    'a play of a title with no server': [good, play(2, USER, bare(movie))],
    'a play of another server’s': [good, play(3, `2:${bare(USER)}`, `2:${bare(movie)}`)],
    'a mark of somebody with no server': [good, JSON.stringify({ t: 'manual_seen', r: { user_id: bare(USER), item_id: movie, created_at: 7 } })],
    'a grant for somebody of another server': [good, JSON.stringify({ t: 'user_permissions', r: { user_id: `2:${bare(USER)}`, permissions: '["sign_in"]', updated_at: 7 } })],
  };
  const state = () => sql("select (select count(*) from playbacks) || ' ' || (select count(*) from manual_seen) || ' ' || (select count(*) from user_permissions) || ' ' || (select count(*) from playbacks where source = 'qa-format')");
  const before = state();
  try {
    for (const [what, rows] of Object.entries(files)) {
      const gz = zlib.gzipSync(Buffer.from([JSON.stringify({ finstats_backup: 2, app_version: '2.5.0', counts: {} }), ...rows].join('\n') + '\n'));
      const r = await call('/api/backups/restore', { method: 'POST', body: new Uint8Array(gz) });
      if (r.status === 202) { const t = await waitForTask('restore'); eq(t.state, 'error', `${what}: the restore went through (${t.message})`); assert(/not a FinStats backup/i.test(t.error || ''), `${what}: ${t.error}`); }
      else assert(r.status >= 400 && r.status < 500, `${what} → ${r.status} ${r.text}`);
      eq(state(), before, `${what}: something of the file was restored, the good row beside it or the bad one`);
    }
    // The same rows in a file that is what it says: today's kind with every id of the first server, and the kind from before
    // 2.5.0 with no server anywhere. Each is restored, so it was the ids that were refused and not the shape of these files.
    for (const [kind, head, user, item, n] of [['today’s', { finstats_backup: 2, app_version: '2.5.0', counts: {} }, USER, movie, 8], ['the kind from before 2.5.0', { finstats_backup: 1, app_version: '2.4.1', counts: {} }, bare(USER), bare(movie), 9]]) {
      const gz = zlib.gzipSync(Buffer.from([JSON.stringify(head), play(n, user, item)].join('\n') + '\n'));
      eq((await call('/api/backups/restore', { method: 'POST', body: new Uint8Array(gz) })).status, 202, kind);
      const t = await waitForTask('restore'); eq([t.state, t.result && t.result.plays_imported], ['ok', 1], `${kind}: ${t.error}`);
      eq(sql(`select user_id || ' ' || item_id || ' ' || server_id from playbacks where source_id = 'qa-format-${n}'`), `${USER} ${movie} 1`, `${kind}: the play is his, of that film, on the first server`);
    }
  } finally { execFileSync('sqlite3', [process.env.QA_DB, `DELETE FROM playbacks WHERE source = 'qa-format'; DELETE FROM manual_seen WHERE created_at = 7; DELETE FROM user_permissions WHERE updated_at = 7 AND user_id <> '${USER}'`]); }
});

section('Capacity');
// 2.3.0: worked out after a read of the server's details and after a library read, never on a request, from what finstats
// already holds. Here first as an install whose Jellyfin reports no disks (before 10.11), then, below, as one that does.
const capacity = () => ok('/api/server/capacity');
const runServerRead = async () => { eq((await call('/api/tasks/sync_server/run', { method: 'POST' })).status, 202); const t = await waitForTask('sync_server'); eq(t.state, 'ok', t.error); };
await check('without free space from Jellyfin, Capacity tells growth and the busiest moments and invents no disk', async () => {
  await runServerRead();
  const c = await capacity();
  eq(c.free_space_reported, false); eq(c.disks, []);
  assert(c.growth.length > 0 && c.growth.every((g) => g.library && g.added_bytes >= 0), JSON.stringify(c.growth));
  assert(c.busiest.length > 0 && c.busiest.length <= 5, JSON.stringify(c.busiest));
  const b = c.busiest[0];
  eq(b.transcodes, b.hardware + b.software + b.unsaid, 'every transcode is hardware, software or not said');
  assert(c.busiest.every((m, i) => i === 0 || m.streams <= c.busiest[i - 1].streams), 'busiest first');
  // The Playback page counts plays over the minimum length only; Capacity counts every stream the server served.
  const peak = (await ok('/api/stats/insights?days=0')).concurrency.peak;
  assert(b.streams >= peak, `the busiest moment (${b.streams}) is quieter than the Playback page's peak (${peak})`);
  assert(c.findings.every((f) => f.kind !== 'runway'), 'a disk finding without a disk');
});
await check('Capacity is for those who may see the server', async () => {
  await call(`/api/permissions/users/${USER}`, { method: 'PUT', body: { permissions: ['sign_in'] } });
  eq((await call('/api/server/capacity', { as: 'user' })).status, 403);
  await call(`/api/permissions/users/${USER}`, { method: 'PUT', body: { permissions: ['sign_in', 'see_server'] } });
  eq((await call('/api/server/capacity', { as: 'user' })).status, 200);
  await call(`/api/permissions/users/${USER}`, { method: 'PUT', body: { permissions: ['sign_in'] } });
});

section('What Jellyfin says about itself');
// Until now the pretend Jellyfin answered devices, plugins and its activity log with nothing and had no disks at all, so
// none of the code that reads them had ever been handed anything to read. Switched on, it answers each as a real one does.
await check('a server read stores its devices, plugins and disks, leaving out what cannot be true', async () => {
  eq((await fetch(`${JF}/qa/server?on=1`)).status, 200);
  try {
    eq((await call('/api/tasks/sync_server/run', { method: 'POST' })).status, 202);
    const t = await waitForTask('sync_server'); eq(t.state, 'ok', t.error);
    assert(/^2 devices, 2 plugins/.test(t.message || t.result || ''), `the task says ${JSON.stringify(t.message || t.result)}`);
    const s = await ok('/api/server');
    eq(s.plugins.map((p) => [p.name, p.version, p.status]).sort(), [['Open Subtitles', '20.0.0.0', 'Active'], ['Trakt', '25.0.0.0', 'Disabled']]);
    // Disks: the server's own folders by what they are for, and each library's, and never the share that answered -1.
    const disks = s.storage.map((d) => [d.kind, d.label, d.path]);
    for (const want of [['system', 'Program data', '/config'], ['system', 'Cache', '/cache'], ['system', 'Metadata', '/config/metadata'], ['system', 'Logs', '/config/log'],
      ['library', 'Films', '/media/films'], ['library', 'Shows', '/media/shows']]) assert(disks.some((d) => JSON.stringify(d) === JSON.stringify(want)), `no ${want.join(' ')}: ${JSON.stringify(disks)}`);
    assert(!disks.some((d) => d[2] === '/mnt/share/shows'), 'a folder of -1 bytes is listed');
    // An empty transcode folder is still a disk (nothing used is a fact); a folder of no size at all is not.
    assert(s.storage.every((d) => d.free_bytes >= 0 && d.used_bytes >= 0 && d.free_bytes + d.used_bytes > 0), JSON.stringify(s.storage));
    // Devices: the name its owner gave it wins, a user id however Jellyfin wrote it is the same person, and a device nobody signed in on is not one.
    const devices = Object.fromEntries(s.devices.map((d) => [d.device_id, d]));
    eq([devices['qa-device-tv']?.name, devices['qa-device-tv']?.app, devices['qa-device-tv']?.app_version], ['Living room', 'Jellyfin for Tizen', '1.2.3']);
    eq(devices['qa-device-phone']?.last_user_id, sql("select id from users where name = 'maria'"), 'a dashed, capitalised user id was not read as that person');
    eq(devices['qa-device-phone']?.last_user_name, 'maria');
    assert(!('qa-device-orphan' in devices), 'a device without a user was stored');
    eq(devices['qa-device-tv'].last_seen, Date.parse('2026-01-02T20:00:00Z') / 1000, 'seven-digit fractions of a second were not read');
    // A second read changes nothing it already had.
    eq((await call('/api/tasks/sync_server/run', { method: 'POST' })).status, 202); await waitForTask('sync_server');
    eq(sql("select count(*) from devices where device_id like 'qa-device-%'"), '2', 'a second read doubled the devices');
  } finally {
    await fetch(`${JF}/qa/server?on=0`);
  }
});
await check('the activity log is read page by page, the system is nobody, and reading it again adds nothing', async () => {
  const before = Number(sql('select count(*) from server_events'));
  const newestHere = Number(sql('select ifnull(max(date), 0) from server_events'));
  const n = 1200;   // more than two of finstats' pages of 500
  // The seeded log runs up to now, so the pretend one is set after it: every entry newer than what is here.
  const switched = await (await fetch(`${JF}/qa/server?on=1&log=${n}&newest=${(newestHere + 120 + n * 60) * 1000}`)).json();
  try {
    // What the read may ask for: everything since a minute before the newest entry already here.
    const since = newestHere - 60;
    const expect = Array.from({ length: n }, (_, i) => Math.floor((switched.newest_ms - i * 60_000) / 1000)).filter((s) => s >= since).length;
    eq(expect, n, 'the pretend log does not start after the seeded one');
    eq((await call('/api/tasks/sync_events/run', { method: 'POST' })).status, 202);
    const t = await waitForTask('sync_events'); eq(t.state, 'ok', t.error);
    eq(Number(sql('select count(*) from server_events')), before + expect, 'not every page was read, or one was read twice');
    const asked = (await (await fetch(`${JF}/qa/requests?since=0`)).json()).requests.filter((q) => q.includes('/System/ActivityLog/Entries')).slice(-4);
    assert(asked.some((q) => /startIndex=1000/.test(q)), `the third page was never asked for: ${asked.join(' | ')}`);
    // The empty GUID is the server itself: no user. A real user's entry keeps who it was, and an address in its text is read out of it.
    eq(sql("select count(*) from server_events where type = 'PluginUpdated' and user_id is not null and id >= 700000"), '0', 'the server was taken for a person');
    eq(sql(`select distinct user_id from server_events where type = 'SessionStarted' and id >= 700000`), sql("select id from users where name = 'alex'"));
    eq(sql("select distinct remote_ip from server_events where type = 'SessionStarted' and id >= 700000"), '192.168.1.23', 'the address was not read from the entry');
    eq(sql("select distinct ifnull(remote_ip, 'null') from server_events where type = 'PluginUpdated' and id >= 700000"), '', 'an entry without an address has no address');
    eq(sql("select distinct severity from server_events where type = 'SubtitleDownloadFailure' and id >= 700000"), 'Error');
    // The log page lists them, filtered as asked.
    const page = await ok('/api/events?type=SubtitleDownloadFailure&per_page=5');
    assert(page.total >= Math.floor(expect / 4) && page.rows.every((e) => e.type === 'SubtitleDownloadFailure'), JSON.stringify(page).slice(0, 300));
    // Again: only what is newer than what it has is asked for, and nothing is written twice.
    eq((await call('/api/tasks/sync_events/run', { method: 'POST' })).status, 202); await waitForTask('sync_events');
    eq(Number(sql('select count(*) from server_events')), before + expect, 'reading the log again wrote entries twice');
  } finally {
    await fetch(`${JF}/qa/server?on=0`);
  }
});

await check('Capacity: disks from 10.11 storage, a scan that runs a third of the time, and its dismissal shared with Library health', async () => {
  await fetch(`${JF}/qa/server?on=1`); await fetch(`${JF}/qa/scan-busy?on=1`);
  try {
    await runServerRead();
    const c = await capacity();
    eq(c.free_space_reported, true);
    const films = c.disks.find((d) => d.folders.includes('/media/films'));
    assert(films && films.free_bytes === 1_200_000_000_000 && films.libraries.includes('Films'), JSON.stringify(c.disks));
    assert(!c.disks.some((d) => d.folders.includes('/mnt/share/shows')), 'a share of -1 bytes became a disk');
    const scan = c.findings.find((f) => f.kind === 'scan_busy');
    assert(scan, `no scan finding: ${JSON.stringify(c.findings)}`);
    eq([scan.key, scan.evidence.interval_s, scan.evidence.last_duration_s, scan.evidence.duty_pct], ['capacity:scan_busy', 3600, 1200, 33]);
    eq(scan.dismissed, false);
    // One dismissal for both: Library health's endpoints take a Capacity finding.
    eq((await call('/api/library/health/dismiss', { method: 'POST', body: { key: scan.key, note: 'a big library, on purpose' } })).status, 200);
    const d = (await capacity()).findings.find((f) => f.key === scan.key);
    eq([d.dismissed, d.note], [true, 'a big library, on purpose']);
    eq(sql("select count(*) from audit where kind = 'finding_dismissed' and target = 'capacity:scan_busy'"), '1', 'not in the audit log');
    eq((await call('/api/library/health/undismiss', { method: 'POST', body: { key: scan.key } })).status, 200);
    eq((await capacity()).findings.find((f) => f.key === scan.key).dismissed, false);
  } finally {
    await fetch(`${JF}/qa/scan-busy?on=0`); await fetch(`${JF}/qa/server?on=0`);
  }
});

section('Patch notes');
// The notes whole, as the page reads them when everything is read: fifty releases an answer, from the one after the last.
const patchNotes = async (lang) => {
  const headers = lang ? { 'Accept-Language': lang } : {};
  const first = (await call('/api/changelog', { headers })).json, order = first.versions.map((v) => v.version), releases = [];
  while (releases.length < order.length) {
    const more = (await call(`/api/changelog?from=${order[releases.length]}&limit=50`, { headers })).json.releases;
    assert(more.length, `from=${order[releases.length]} told no release`);
    releases.push(...more);
  }
  return { first, order, releases };
};
await check('the Patch notes are answered a few releases at a time: the newest two unless asked, any by from and limit, and every version in a line', async () => {
  const first = (await call('/api/changelog')).json;
  hasKeys(first, ['current', 'versions', 'releases']);
  const order = first.versions.map((v) => v.version);
  assert(order.length > 10 && new Set(order).size === order.length, `the list of versions: ${order.length}`);
  eq(first.releases.map((r) => r.version), order.slice(0, 2), 'the newest two, unless asked');
  eq(first.current, order[0], 'the running version is the newest release');
  // The list says of each what the page draws its frame from and reckons a chunk by: no notes, but how many there are.
  for (const v of first.versions) hasKeys(v, ['version', 'date', 'started', 'summary', 'notes'], v.version);
  assert(!JSON.stringify(first.versions).includes('"groups"'), 'the list of versions carries the notes');
  // Read whole, fifty at a time, it is every release once and in order, and the list counted its notes rightly.
  const whole = [];
  for (let at = 0; at < order.length;) {
    const { releases, versions } = (await call(`/api/changelog?from=${order[at]}&limit=50`)).json;
    assert(releases.length && releases.length <= 50, `from ${order[at]}: ${releases.length} releases`);
    eq(versions, first.versions, 'the list is the same wherever the answer begins');
    whole.push(...releases); at += releases.length;
  }
  eq(whole.map((r) => r.version), order, 'every release once, in order');
  eq(whole.map((r) => [r.date, r.started, r.summary, r.groups.reduce((n, g) => n + g.items.length, 0)]), first.versions.map((v) => [v.date, v.started, v.summary, v.notes]), 'the list and the releases disagree');
  // One release by its version, the edges of limit, and a version there is no release of.
  const at = Math.floor(order.length / 2), deep = order[at];
  eq((await call(`/api/changelog?from=${deep}&limit=1`)).json.releases.map((r) => r.version), [deep]);
  eq((await call(`/api/changelog?from=${deep}&limit=3`)).json.releases.map((r) => r.version), order.slice(at, at + 3));
  eq((await call('/api/changelog?limit=0')).json.releases.length, 1, 'limit=0 tells one');
  eq((await call('/api/changelog?limit=100000')).json.releases.length, Math.min(50, order.length), 'never more than fifty');
  eq((await call(`/api/changelog?from=${order.at(-1)}&limit=9`)).json.releases.map((r) => r.version), [order.at(-1)], 'the oldest is the end');
  for (const none of ['9.9.9', 'v' + order[0], '', '..%2Fstatus', '%00']) eq((await call(`/api/changelog?from=${none}&limit=3`)).json.releases, [], `from=${none}`);
  eq((await call('/api/changelog?limit=abc')).status, 400, 'a limit that is no number');
  // The first answer is small: that is the point of it. Told whole it was 150 KB when this was written.
  const size = JSON.stringify(first).length, all = JSON.stringify(whole).length;
  assert(size * 4 < all, `the first answer is ${size} bytes of ${all}`);
  eq((await call('/api/openapi.json')).json.paths['/changelog'].get.parameters.map((p) => p.name).sort(), ['from', 'limit'], 'what the description says /changelog reads');
});

section('Languages');
await check('the Patch notes answer in the language the page asks for, the structure the same in every one', async () => {
  // Every release, not the two the first answer tells: a translation that lost a note of 1.2.0 is as wrong as one that lost today's.
  const [gb, nb, nn, us, none] = await Promise.all(['en-GB', 'nb-NO,nb;q=0.9,en;q=0.5', 'nn', 'en-US', null].map(patchNotes));
  // Asked in no language it answers in the default (`i18n::DEFAULT`, American English): the two differ in a spelling, not in a title.
  eq(none.first.releases[0].summary, gb.first.releases[0].summary, 'no header names a release otherwise than English does');
  eq(none.releases, us.releases, 'no header is not the default language');
  // The 2.3.0 title by its version: a patch release after it (2.3.1) has no title of its own. The list of versions says it too.
  const title = (x) => x.releases.find((r) => r.version === '2.3.0').summary;
  assert(/languages/.test(title(gb)) && /språk/.test(title(nb)) && /språk/.test(title(nn)), `the 2.3.0 titles: ${[gb, nb, nn].map(title).join(' | ')}`);
  for (const x of [gb, nb, nn]) eq(x.first.versions.find((v) => v.version === '2.3.0').summary, title(x), 'the list of versions names 2.3.0 in another language than its release');
  assert(nb.releases[0].summary !== nn.releases[0].summary || nb.releases[0].groups[0].items[0] !== nn.releases[0].groups[0].items[0], 'Bokmål and Nynorsk are the same text');
  const shape = (x) => x.releases.map((r) => [r.version, r.date, r.groups.map((g) => [g.kind, g.items.length])]);
  assert(shape(gb).length > 10, `only ${shape(gb).length} releases compared`);
  for (const x of [nb, nn, us]) {
    eq(shape(x), shape(gb), 'another shape');
    eq(x.first.versions.map((v) => [v.version, v.date, v.started, v.notes]), gb.first.versions.map((v) => [v.version, v.date, v.started, v.notes]), 'another list of versions');
  }
  assert(us.releases.some((r) => r.groups.some((g) => g.items.some((i) => /\bcolor/.test(i)))) && !us.releases.some((r) => r.groups.some((g) => g.items.some((i) => /\bcolour/.test(i)))), 'American English spells colour its own way');
});
await check('an error is said in the page’s language, and a language FinStats does not speak is British English', async () => {
  const said = async (lang) => (await call('/api/no-such-endpoint', { headers: { 'Accept-Language': lang } })).json.error;
  eq(await said('nn-NO'), 'Fann ikkje endepunktet');
  eq(await said('nb'), 'Fant ikke endepunktet');
  eq(await said('no'), 'Fant ikke endepunktet', 'Norwegian without saying which is Bokmål');
  eq(await said('eo, ar;q=0.8'), 'Endpoint not found');
  eq(await said('de-AT'), 'Endpunkt nicht gefunden', 'German from Austria is German');
  eq(await said('en;q=0.1, nn;q=0.9'), 'Fann ikkje endepunktet', 'the weights decide');
});
await check('the language chosen in FinStats (its cookie) beats the browser’s own, which a picture fetched by the browser carries', async () => {
  const r = await fetch(`${BASE}/api/no-such-endpoint`, { headers: { Cookie: `finstats_session=${process.env.ADMIN_TOKEN}; finstats_lang=nn-NO`, 'Accept-Language': 'en-US,en;q=0.9' } });
  eq((await r.json()).error, 'Fann ikkje endepunktet');
  const odd = await fetch(`${BASE}/api/no-such-endpoint`, { headers: { Cookie: 'finstats_lang=xx-YY', 'Accept-Language': 'nb' } });
  eq((await odd.json()).error, 'Fant ikke endepunktet', 'a cookie naming no language FinStats speaks is passed over');
});
await check('the catalogues are served as the pages fetch them', async () => {
  for (const tag of ['en-GB', 'en-US', 'nb-NO', 'nn-NO', 'de-DE', 'ja-JP', 'zh-TW', 'hi-IN']) {
    const r = await fetch(`${BASE}/assets/i18n/${tag}.json`);
    eq(r.status, 200, tag); assert((r.headers.get('content-type') || '').includes('json'), `${tag}: ${r.headers.get('content-type')}`);
    eq((await r.json()).$meta.tag, tag);
  }
  eq((await fetch(`${BASE}/assets/i18n/eo-XX.json`)).status, 404);
});

section('The days from one to another (from, to)');
{
  // Plays in a time nobody else played in, written here to the second: the days asked for are 30 March to 1 April 2019, with the
  // night London puts its clock forward inside, so a day counted in UTC, or one of 24 hours always, counts another play.
  const write = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 5000', process.env.QA_DB, q], { encoding: 'utf8' }).trim();
  const [film, inLibrary] = write("select i.id, i.library_id from items i join item_people p on p.item_id = i.id where i.type = 'Movie' and i.removed = 0 and i.genres is not null order by i.name limit 1").split('|');
  const credited = write(`select person_id from item_people where item_id = '${film}' order by person_id limit 1`), abroad = '192.0.2.14';
  const SAM = process.env.USER_ID, at = (text) => Date.parse(text) / 1000;
  const MOMENTS = {
    first: [at('2019-03-20T12:00:00Z')],                                                        // the administrator's alone
    before: [at('2019-03-26T23:59:59Z')],
    previous: [at('2019-03-27T00:00:00Z'), at('2019-03-29T23:59:59Z')],
    inside: [at('2019-03-30T00:00:00Z'), at('2019-03-31T12:00:00+01:00'), at('2019-04-01T23:59:59+01:00')],
    after: [at('2019-04-02T00:00:00+01:00')],
  };
  const evenings = [...MOMENTS.before, ...MOMENTS.previous, ...MOMENTS.inside, ...MOMENTS.after];
  const play = (who, name, start, group) => `INSERT INTO playbacks(source, source_id, user_id, user_name, item_id, item_name, item_type, library_id, started_at, ended_at, duration_s, runtime_s, client, device_name, remote_ip, is_local, play_method, group_id)
    VALUES ('live', 'qa-days-${who}-${start}', '${who}', '${name}', '${film}', 'QA days', 'Movie', '${inLibrary}', ${start}, ${start + 600}, 600, 600, 'QA days app', 'QA', '${abroad}', 0, 'DirectPlay', ${group});`;
  write([play(ADMIN, 'alex', MOMENTS.first[0], 'NULL'), ...evenings.flatMap((start, i) => [play(ADMIN, 'alex', start, 990001 + i), play(SAM, 'sam', start, 990001 + i),
    `INSERT INTO server_events(id, date, name, type, severity, remote_ip) VALUES (${990001 + i}, ${start}, 'Failed login try from qa-days', 'AuthenticationFailed', 'Error', '${abroad}');`])].join('\n'));

  const sum = (rows, of = (r) => r.plays) => (rows || []).reduce((n, r) => n + of(r), 0);
  const me = (as) => (as === 'user' ? SAM : ADMIN);
  // What each answer counts of those plays. `people`: how many of the two it is about, for whoever sees everybody.
  const COUNTS = {
    '/activity': { path: () => '/activity?per_page=200', count: (d) => d.total, also: (d) => eq(d.rows.length, Math.min(200, d.total)) },
    '/items/{id}': { path: () => `/items/${film}?`, count: (d) => d.totals.plays },
    '/libraries': { path: () => '/libraries?', count: (d) => sum(d.libraries) },
    '/libraries/{id}': { path: () => `/libraries/${inLibrary}?`, count: (d) => sum(d.daily) },
    '/people/{id}': { path: () => `/people/${credited}?`, count: (d) => d.totals.plays },
    '/security': { path: () => '/security?', count: (d) => sum(d.places), gated: true },
    '/stats/groups': { path: () => '/stats/groups?', count: (d) => d.totals.sessions * 2, evenings: true },
    '/stats/heatmap': { path: () => '/stats/heatmap?', count: (d) => sum(d.plays.flat(), (n) => n) },
    '/stats/insights': { path: () => '/stats/insights?', count: (d) => sum(d.completion) },
    '/stats/overview': { path: () => '/stats/overview?', count: (d) => d.totals.plays },
    '/stats/playback': { path: () => '/stats/playback?', count: (d) => sum(d.methods) },
    '/stats/split': { path: () => '/stats/split?group=user&by=type&limit=50&', count: (d) => sum(d.rows) },
    '/stats/top': { path: () => '/stats/top?kind=movies&limit=50&', count: (d) => sum(d.rows.filter((r) => r.id === film)) },
    '/users': { path: () => '/users?', count: (d) => sum(d.users) },
    '/users/{id}': { path: (as) => `/users/${me(as)}?`, count: (d) => d.totals.plays, people: 1 },
    '/stats/files': { path: () => '/stats/files?', count: null },   // what it lists needs more than a play: looked at below
  };
  // `days` of these is another thing: how far ahead, or the services' own history.
  const AHEAD = ['/calendar.ics', '/downloads/history', '/requests/summary', '/upcoming', '/upcoming.ics'];
  const get = async (name, query, as = 'admin') => ok(`/api${COUNTS[name].path(as)}&${query}`.replace('?&', '?'), { as });
  const counted = async (name, query, as) => COUNTS[name].count(await get(name, query, as));
  const each = async (ask) => { const wrong = []; for (const [name, it] of Object.entries(COUNTS)) if (it.count) await ask(name, it).catch((e) => wrong.push(`${name}: ${e.message}`)); eq(wrong, []); };
  try {
    await check('every endpoint that takes days takes from and to, and is tried here', async () => {
      const spec = (await ok('/api/openapi.json')).paths, reads = (path) => (spec[path].get?.parameters || []).map((x) => x.name);
      const days = Object.keys(spec).filter((path) => reads(path).includes('days') && !AHEAD.includes(path));
      eq(days.filter((path) => !reads(path).includes('from') || !reads(path).includes('to')), [], 'days and no from and to');
      eq(days.sort(), Object.keys(COUNTS).sort(), 'the endpoints tried here');
    });
    await check('both ends are counted and nothing outside, on every one of them: across the night the clocks change, and the ends the other way round', () => each(async (name, { people = 2, also }) => {
      const d = await get(name, 'from=2019-03-30&to=2019-04-01');
      eq(COUNTS[name].count(d), 3 * people, 'from 30 March to 1 April'); also?.(d);
      eq(await counted(name, 'from=2019-04-01&to=2019-03-30'), 3 * people, 'the other way round');
      eq(await counted(name, 'from=2019-04-01&to=2019-04-01'), people, 'one day'); eq(await counted(name, 'from=2019-04-02&to=2019-04-02'), people, 'the day after');
      eq(await counted(name, 'from=2019-04-03&to=2019-12-31'), 0, 'nothing was played');
      eq(await counted(name, 'days=7&from=2019-03-30&to=2019-04-01'), 3 * people, 'days beside them');
    }));
    await check('from alone runs until today and to alone from the beginning: the two are everything, once', () => each(async (name, { people = 2, evenings: groups }) => {
      const [all, since, until] = [await counted(name, 'days=0'), await counted(name, 'from=2019-03-30'), await counted(name, 'to=2019-03-29')];
      eq(until, 3 * people + (groups ? 0 : 1), 'until 29 March'); eq(since, all - until, 'from 30 March on'); assert(since > 3 * people || name === '/items/{id}', `only ${since} since`);
      eq(await counted(name, 'from=2019-03-30&to=2199-01-01'), since, 'a last day that has not come is today');
    }));
    await check('the last seven days by name are the last seven days by number', () => each(async (name) => {
      const today = write("select date('now')"), from = write("select date('now', '-6 days')");
      if (new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format() !== today) return;   // midnight, here and there
      eq(await counted(name, `from=${from}&to=${today}`), await counted(name, 'days=7'));
    }));
    await check('previous is as many days right before, and a chart has a column for each day and no other', async () => {
      const d = await get('/stats/overview', 'from=2019-03-30&to=2019-04-01');
      eq([d.previous.plays, d.previous.watch_s, d.totals.watch_s], [4, 2400, 3600]); eq([d.bucket, d.daily.map((x) => [x.date, x.plays])], ['day', [['2019-03-30', 2], ['2019-03-31', 2], ['2019-04-01', 2]]]);
      const together = await get('/stats/groups', 'from=2019-03-30&to=2019-04-01');
      eq([together.previous.sessions, together.series.map((x) => x.date)], [2, ['2019-03-30', '2019-03-31', '2019-04-01']]);
      eq((await get('/stats/overview', 'to=2019-04-01')).previous ?? null, null, 'nothing is before the beginning');
      const insights = await get('/stats/insights', 'from=2019-03-30&to=2019-04-01');
      eq([insights.failed_logins.length, insights.concurrency.series.length, insights.concurrency.peak], [3, 3, 2], 'failed sign-ins, and the streams at once');
      const security = await get('/security', 'from=2019-03-30&to=2019-04-01');
      eq([sum(security.failed, (x) => x.attempts), security.countries.map((x) => [x.code, x.plays])], [3, [['BR', 6]]]);
    });
    await check('files worth a look are of the days asked for: one that would not play is gone from the days before it was tried', async () => {
      const [tried] = (await get('/stats/files', 'days=0')).broken; assert(tried, 'the seed has no file that will not play');
      const day = (moment) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(moment * 1000), had = async (query) => (await get('/stats/files', query)).broken.some((x) => x.id === tried.id);
      eq([await had(`from=2019-01-01&to=${day(tried.last_tried_at)}`), await had(`from=2019-01-01&to=${day(tried.last_tried_at - 40 * 86400)}`), await had('from=2019-03-30&to=2019-04-01')], [true, false, false]);
    });
    await check('what is not a day is refused, 400, on every one of them', async () => {
      const wrong = [];
      for (const name of Object.keys(COUNTS)) for (const query of ['from=yesterday', 'from=2019-02-30', 'to=31.10.2019', 'from=', 'to=2019-04-01%27%20OR%201=1', 'from=2019-03-30T00:00', 'from=99999-01-01', 'from=30']) {
        const r = await call(`/api${COUNTS[name].path('admin')}&${query}`.replace('?&', '?'));
        if (r.status !== 400) wrong.push(`${name} ${query}: ${r.status}`);
      }
      eq(wrong, []);
    });
    await check('somebody without permissions is answered about their own plays alone, whatever days and whoever they name', () => each(async (name, { gated, evenings: groups }) => {
      for (const query of ['from=2019-03-30&to=2019-04-01', `from=2019-03-30&to=2019-04-01&user_id=${encodeURIComponent(ADMIN)}`]) {
        const r = await call(`/api${COUNTS[name].path('user')}&${query}`.replace('?&', '?'), { as: 'user' });
        if (gated) { eq(r.status, 403, 'status'); continue; }
        eq(r.status, 200, query); eq(COUNTS[name].count(r.json), groups ? 6 : 3, groups ? 'the evenings they were at' : 'their own three');
      }
      if (!gated) eq(await counted(name, 'to=2019-03-25', 'user'), 0, 'the one evening that is somebody else’s');
    }));
    await check('/api/auth/me says the day the history begins: everybody’s for whoever sees everybody, their own for anybody else, and not one in the trash', async () => {
      const first = async (as) => (await ok('/api/auth/me', { as })).user.first_day;
      eq([await first('admin'), await first('user')], ['2019-03-20', '2019-03-26']);
      write(`UPDATE playbacks SET deleted_at = 1 WHERE source_id = 'qa-days-${ADMIN}-${MOMENTS.first[0]}'`);
      eq([await first('admin'), await first('user')], ['2019-03-26', '2019-03-26'], 'the first one in the trash');
    });
  } finally { write("DELETE FROM playbacks WHERE source_id LIKE 'qa-days-%'; DELETE FROM server_events WHERE id BETWEEN 990001 AND 990099"); }
}

section('Load and size');
await check('20 dashboards at once are all answered, in under 2 s', async () => {
  const t0 = performance.now();
  const rs = await Promise.all(Array.from({ length: 20 }, () => Promise.all(['/api/stats/overview?days=30', '/api/stats/top?kind=series&days=30', '/api/stats/heatmap?days=30', '/api/now-playing', '/api/activity?days=30'].map((p) => call(p)))));
  const ms = performance.now() - t0; assert(rs.flat().every((r) => r.status === 200), 'a request failed under load'); assert(ms < 2000, `${ms.toFixed(0)} ms`); return `${ms.toFixed(0)} ms for 100 requests`;
});
await check('pages are small on the wire', async () => {
  const r = await call('/api/activity?days=0&per_page=50', { raw: true, headers: { 'Accept-Encoding': 'gzip' } }); eq(r.headers.get('content-encoding'), 'gzip', 'JSON is compressed');
  // As they are sent: `fetch` unpacks an answer before its length can be asked for.
  const sent = (p) => new Promise((done, failed) => { http.get(BASE + p, { headers: { 'Accept-Encoding': 'gzip' } }, (res) => { let n = 0; if (res.statusCode !== 200) failed(new Error(`${p} → ${res.statusCode}`)); res.on('data', (d) => { n += d.length; }); res.on('end', () => done(n)); }).on('error', failed); });
  // All a first visit fetches before a page is drawn, in either layout: the page, its stylesheets and every script.
  const { finstats, simple } = await layouts(), said = [];
  for (const [layout, entry, sheets] of [['FinStats', finstats, []], ['Simple mode', simple, ['/assets/simple-tokens.css', '/assets/simple.css']]]) {
    const files = new Set(['/', '/assets/finui.css', '/assets/finmotion.css', '/assets/app.css', ...sheets, '/assets/js/theme.js', ...(await scripts('/assets/js/main.js')).keys(), ...(await scripts(entry)).keys()]);
    let total = 0;
    for (const p of files) total += await sent(p);
    assert(total < 400_000, `${layout}: ${total} bytes in ${files.size} files`);
    said.push(`${(total / 1024).toFixed(0)} KB in ${files.size} files for ${layout}`);
  }
  return said.join(', ');
});

// ---------------------------------------------------------------- the auth boundary, every endpoint
// The whole point: every endpoint that should require a session does, no endpoint the UI needs is
// accidentally sealed shut, and a permission-gated one turns a signed-in-but-unprivileged caller away.
// The table below is checked against the routes actually wired in `src/api.rs`, so a route added or
// removed without classifying it here fails the suite rather than going untested.
//   public: answered without a session (the wizard, sign-in, status, sign-out)
//   user:   needs a session; any signed-in user is admitted (authorisation on the row is checked elsewhere)
//   gated:  needs a session AND a permission; a signed-in user without it is refused 403
import { readFileSync, writeFileSync } from 'node:fs';

section('Auth boundary: every endpoint, with and without a session');

const AUTH = [
  ['GET', '/status', 'public'],
  ['POST', '/setup/test', 'public'],
  ['POST', '/setup', 'public'],
  ['POST', '/auth/login', 'public'],
  ['POST', '/auth/logout', 'public'],
  ['GET', '/auth/quick-connect', 'public'],       // signing in with a code: whether it is offered, a code, is it approved, give up
  ['POST', '/auth/quick-connect', 'public'],
  ['POST', '/auth/quick-connect/{id}', 'public'], // 404 to a browser that did not ask for the code
  ['DELETE', '/auth/quick-connect/{id}', 'public'],
  ['GET', '/auth/me', 'user'],
  ['GET', '/summary', 'user'],
  ['GET', '/now-playing', 'user'],
  ['GET', '/live', 'user'],
  ['GET', '/stats/overview', 'user'],
  ['GET', '/stats/top', 'user'],
  ['GET', '/stats/heatmap', 'user'],
  ['GET', '/stats/split', 'user'],
  ['GET', '/stats/spans', 'user'],
  ['GET', '/stats/playback', 'user'],
  ['GET', '/stats/insights', 'user'],
  ['GET', '/stats/files', 'user'],
  ['GET', '/keys', 'user'],
  ['POST', '/keys', 'user'],
  ['DELETE', '/keys/{id}', 'user'],
  ['PUT', '/keys/{id}', 'user'],
  ['POST', '/keys/{id}/roll', 'user'],
  ['GET', '/keys/permissions', 'user'],
  ['GET', '/keys/verify', 'user'],
  ['POST', '/keys/templates', 'user'],
  ['DELETE', '/keys/templates/{id}', 'user'],
  ['GET', '/openapi.json', 'user'],
  ['GET', '/audit', 'gated'],
  ['GET', '/me/public-profile', 'user'],
  ['PUT', '/me/public-profile', 'user'],
  ['GET', '/me/appearance', 'user'],
  ['PUT', '/me/appearance', 'user'],
  ['PUT', '/me/welcomed', 'user'],
  ['POST', '/me/public-profile/reset', 'user'],
  ['GET', '/public-profiles', 'gated'],
  ['DELETE', '/public-profiles/{id}', 'gated'],
  ['GET', '/public/{token}', 'public'],          // what one person published, to anyone holding the link, and nothing else
  ['GET', '/public/{token}/img/{item_id}', 'public'],
  ['GET', '/public/{token}/avatar', 'public'],
  ['GET', '/u/{token}', 'public'],               // the page itself, outside /api
  ['GET', '/u/{token}/card.png', 'public'],      // and its card, which a chat app fetches with no cookie
  ['GET', '/u/{token}/recap/{chapter}', 'public'], // the published year, card by card
  ['GET', '/u/{token}/recap.zip', 'public'],
  ['GET', '/calendar.ics', 'key'],
  ['GET', '/upcoming.ics', 'user'],   // a key in the address or a Bearer, never the cookie: a subscribed calendar has no cookie, and a cookie here would let a link open a feed
  ['GET', '/stats/groups', 'user'],
  ['GET', '/library/insights', 'user'],
  ['GET', '/library/recent', 'user'],
  ['GET', '/server', 'gated'],
  ['GET', '/jellyfin/jobs', 'gated'],
  ['GET', '/recap', 'user'],
  ['GET', '/recap/cards/{chapter}', 'user'],
  ['GET', '/recap/cards.zip', 'user'],
  ['GET', '/changelog', 'user'],
  ['GET', '/licenses', 'user'],
  ['GET', '/activity', 'user'],
  ['GET', '/activity/{id}', 'user'],
  ['PUT', '/activity/{id}', 'gated'],
  ['GET', '/users', 'user'],
  ['GET', '/users/{id}', 'user'],
  ['GET', '/users/{id}/shows', 'user'],
  ['GET', '/users/{id}/timeline', 'user'],
  ['POST', '/me/seen', 'user'],
  ['GET', '/me/watchlist', 'user'],
  ['GET', '/me/watchlist/keys', 'user'],
  ['POST', '/me/watchlist', 'user'],
  ['DELETE', '/me/watchlist/{id}', 'user'],
  ['GET', '/libraries', 'user'],
  ['GET', '/libraries/{id}', 'user'],
  ['GET', '/libraries/{id}/titles', 'user'],
  ['GET', '/items/{id}', 'user'],
  ['GET', '/people', 'user'],
  ['GET', '/people/{id}', 'user'],
  ['GET', '/search', 'user'],
  ['GET', '/events', 'gated'],
  ['GET', '/security', 'gated'],
  ['GET', '/security/alerts', 'gated'],
  ['POST', '/security/alerts/resolve-all', 'gated'],
  ['POST', '/security/alerts/{id}/resolve', 'gated'],
  ['POST', '/security/alerts/{id}/reopen', 'gated'],
  ['POST', '/security/database', 'gated'],
  ['GET', '/img/item/{id}', 'user'],
  ['GET', '/theme/item/{id}', 'user'],
  ['GET', '/img/user/{id}', 'user'],
  ['GET', '/img/arr/{service_id}/{media_id}', 'user'],
  ['GET', '/upcoming', 'user'],
  ['GET', '/requests', 'user'],
  ['GET', '/requests/summary', 'user'],
  ['GET', '/downloads', 'gated'],
  ['GET', '/downloads/history', 'gated'],
  ['GET', '/notifications', 'gated'],
  ['POST', '/notifications/targets', 'gated'],
  ['PUT', '/notifications/targets/{id}', 'gated'],
  ['DELETE', '/notifications/targets/{id}', 'gated'],
  ['POST', '/notifications/targets/{id}/test', 'gated'],
  ['GET', '/notifications/history', 'gated'],
  ['GET', '/settings', 'gated'],
  ['PUT', '/settings', 'gated'],
  ['POST', '/settings/public-ip', 'gated'],
  ['GET', '/outbound', 'gated'],
  ['GET', '/permissions', 'gated'],
  ['PUT', '/permissions/defaults', 'gated'],
  ['PUT', '/permissions/users/{id}', 'gated'],
  ['GET', '/services', 'gated'],
  ['POST', '/services', 'gated'],
  ['POST', '/services/test', 'gated'],
  ['PUT', '/services/{id}', 'gated'],
  ['DELETE', '/services/{id}', 'gated'],
  ['GET', '/tasks', 'gated'],
  ['POST', '/tasks/{id}/run', 'gated'],
  ['PUT', '/tasks/{id}/triggers', 'gated'],
  ['DELETE', '/tasks/{id}/triggers', 'gated'],
  ['POST', '/import/jellystat', 'gated'],
  ['POST', '/import/streamystats', 'gated'],
  ['GET', '/import/tautulli', 'gated'],
  ['POST', '/import/tautulli', 'gated'],
  ['POST', '/import/tautulli/misplaced', 'gated'],
  ['DELETE', '/import/tautulli', 'gated'],
  ['POST', '/import/tautulli/run', 'gated'],
  ['GET', '/library/missing', 'gated'],
  ['GET', '/library/missing/{id}/candidates', 'gated'],
  ['POST', '/library/locate', 'gated'],
  ['GET', '/library/health', 'gated'],
  ['GET', '/library/health/findings', 'gated'],
  ['POST', '/library/health/dismiss', 'gated'],
  ['POST', '/library/health/undismiss', 'gated'],
  ['GET', '/server/capacity', 'gated'],
  ['GET', '/backups', 'gated'],
  ['POST', '/backups', 'gated'],
  ['POST', '/backups/restore', 'gated'],
  ['GET', '/backups/{name}', 'gated'],
  ['PUT', '/backups/{name}', 'gated'],
  ['POST', '/backups/{name}/restore', 'gated'],
];

const fill = (path) => (path.startsWith('/u/') ? '' : '/api') + path
  .replace('{service_id}', '1').replace('{media_id}', '999999')
  .replace('{name}', 'finstats-backup-20200101-000000.jsonl.gz')
  .replace(/\{[^}]+\}/g, 'f'.repeat(32));
const body = (method) => (method === 'GET' || method === 'DELETE') ? undefined : {};

// 1) The table and the wiring agree, so "every endpoint" stays true as routes come and go.
await check('the auth table lists exactly the routes wired in src/api.rs', async () => {
  const src = readFileSync(path.join(ROOT, 'src/api.rs'), 'utf8');
  const wired = new Set();
  for (const m of src.matchAll(/\.route\("([^"]+)",\s*(.+)\)\s*$/gm)) {
    const path = m[1];
    for (const mm of m[2].matchAll(/(?:axum::routing::)?\b(get|post|put|delete)\(/g)) wired.add(`${mm[1].toUpperCase()} ${path}`);
  }
  const table = new Set(AUTH.map(([mth, p]) => `${mth} ${p}`));
  const missing = [...wired].filter((r) => !table.has(r));
  const stale = [...table].filter((r) => !wired.has(r));
  assert(!missing.length, `routes wired but not classified for auth: ${missing.join(', ')}`);
  assert(!stale.length, `routes classified but no longer wired: ${stale.join(', ')}`);
  return `${wired.size} routes`;
});

// 2) Without a session: public is answered, everything else is 401, never anything that ran.
await check(`without a session, every non-public endpoint is 401 (${AUTH.filter((r) => r[2] !== 'public').length} of ${AUTH.length})`, async () => {
  const wrong = [];
  for (const [method, path, cls] of AUTH) {
    const r = await call(fill(path), { as: null, method, body: body(method) });
    if (cls === 'public') { if (r.status === 401) wrong.push(`${method} ${path} → 401 (should be reachable)`); }
    else if (r.status !== 401) wrong.push(`${method} ${path} → ${r.status} (should require a session)`);
  }
  assert(!wrong.length, wrong.join('\n'));
});

// 3) A signed-in user with no permissions: admitted to user-level endpoints (not 401), refused 403 at
//    every gated one. This is the privilege wall, on every route, in one place.
await check('a signed-in user without permissions is admitted to user endpoints and refused at every gated one', async () => {
  const wrong = [];
  for (const [method, path, cls] of AUTH) {
    if (cls === 'public') continue;
    const r = await call(fill(path), { as: 'user', method, body: body(method) });
    if (cls === 'key') {
      // Only a key opens it, so a cookie alone (the viewer's or anyone's) is 401, not admitted and not 403.
      if (r.status !== 401) wrong.push(`${method} ${path} → ${r.status} (a cookie never opens a key-only route)`);
    } else if (cls === 'user') {
      // Authenticated, so never 401. It may still be 403/404 on a specific row (a bogus id, someone
      // else's): that is authorisation on the resource, checked in "Who may see what", not here.
      if (r.status === 401) wrong.push(`${method} ${path} → 401 (a signed-in user should be admitted)`);
    } else if (method === 'GET') {
      // A read wall: the permission extractor runs before anything else, so a user without it is a clean 403.
      if (r.status !== 403) wrong.push(`${method} ${path} → ${r.status} (a user without the permission should be 403)`);
    } else {
      // A write wall: some handlers parse the body before the permission gate, so a junk body can be a
      // 400 rather than a 403; either way the user is refused. What must never happen is it succeeding.
      if (r.status < 400 || r.status === 401) wrong.push(`${method} ${path} → ${r.status} (a user without the permission must be refused, never 2xx)`);
    }
  }
  assert(!wrong.length, wrong.join('\n'));
});

// 4) An administrator is admitted everywhere: no endpoint answers a valid, fully-privileged session
//    with 401 or 403. (Bogus ids and empty bodies keep the writes from actually doing anything.)
await check('an administrator is admitted to every endpoint (never 401 or 403)', async () => {
  // Bogus ids and empty bodies mean the handlers reject the request (4xx) right after the auth layer
  // admits the administrator, so this proves "admin got past auth" on every route without doing real
  // work. The few writes that do run (a backup, a junk import/restore, the geo-database probe) are
  // harmless on the throwaway instance (the task errors are the deliberately-provoked kind the run
  // allows), and the backup is deleted below.
  const wrong = [];
  for (const [method, path, cls] of AUTH) {
    if (cls === 'public' || cls === 'key') continue;   // a key-only route turns the administrator's cookie away too; their key opens it (the feed section)
    const r = await call(fill(path), { as: 'admin', method, body: body(method) });
    if (r.status === 401 || r.status === 403) wrong.push(`${method} ${path} → ${r.status} (admin was turned away)`);
  }
  assert(!wrong.length, wrong.join('\n'));
  // Tidy up: the sweep fired "Back up now" through POST /backups.
  for (const b of (await ok('/api/backups')).backups) await call(`/api/backups/${b.name}`, { method: 'PUT', body: { deleted: true } });
});

section('An id is Jellyfin’s own wherever it leaves finstats, and finstats’ own wherever it is kept (2.5.0)');
await check('Jellyfin was asked about nobody and nothing by an id with a server in front, in everything this stage made finstats ask', () => jellyfinWasAskedByItsOwnIds(JF, 20));
await check('after everything above, every id in the database is one finstats keeps: none without its server', () => everyIdIsKept());

finish();
