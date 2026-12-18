// The live channel (2.3.0): one WebSocket per tab, from finstats to its own pages. What may open it, what it carries
// to whom, and what it must not cost: not one more /Sessions read, and no Sonarr or Radarr read a page's poll would
// not have made. Its own instance (+800), because it counts requests to the pretend services and must be alone with them.
import WebSocket from 'ws';
import { BASE, check, assert, eq, call, ok, section, finish, from, waitForTask, mint, bare, tellJellyfinItsOwnIds, jellyfinWasAskedByItsOwnIds, everyIdIsKept } from './lib.mjs';

const JF = `http://127.0.0.1:${process.env.QA_JF_PORT}`;
tellJellyfinItsOwnIds(JF);
const ARR = process.env.ARR_BASE;
const WS = BASE.replace(/^http/, 'ws') + '/api/live';
const USER = process.env.USER_ID;
// Whose stream is whose is told by an id, and every "only their own" and "somebody else's" below would be true of an id
// finstats never answers (theirs without its server), whoever's streams were sent. So the id is held to the kept form here,
// and "somebody else" is said of the 32 digits Jellyfin gave a person, which are theirs however the id is written.
if (!/^1:[0-9a-f]{32}$/.test(USER || '')) throw new Error(`USER_ID is not an id finstats keeps: ${USER}`);
const KEPT = /^1:[0-9a-f]{32}$/;
const someoneElse = (x) => bare(x.user_id) !== bare(USER);
const PASSWORD = 'qa-correct-horse';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cookie = (as) => `finstats_session=${as === 'admin' ? process.env.ADMIN_TOKEN : as === 'user' ? process.env.USER_TOKEN : as}`;

/** A socket as a tab opens one: the session cookie and this page's own origin, unless told otherwise. Resolves once
 *  open (or refused, with the status the upgrade got). Frames are kept in order; `next` waits for one of a type. */
function open({ as = 'admin', origin = BASE, headers = {}, url = WS, via } = {}) {
  const h = { ...headers };
  if (as) h.Cookie = cookie(as);
  if (origin) h.Origin = origin;
  const ws = new WebSocket(url, { headers: h, localAddress: via });
  const frames = [];
  const waiters = [];
  const s = { ws, frames, status: 101, closed: null };
  s.done = new Promise((resolve) => ws.on('close', (code, reason) => { s.closed = { code, reason: String(reason) }; resolve(s.closed); }));
  ws.on('message', (data) => {
    const f = JSON.parse(String(data));
    frames.push(f);
    for (const w of waiters.splice(0)) w();
  });
  s.next = async (type, ms = 4000, after = 0, when = () => true) => {
    const end = Date.now() + ms;
    for (;;) {
      const f = frames.slice(after).find((x) => x.type === type && when(x));
      if (f) return f;
      if (Date.now() > end || s.closed) throw new Error(`no such ${type} frame in ${ms} ms (got ${frames.map((x) => x.type === 'now_playing' ? `now_playing[${x.data.sessions.map((y) => (y.is_paused ? 'P' : '>')).join('')}]` : x.type).join(', ') || 'nothing'}${s.closed ? `; closed ${s.closed.code}` : ''})`);
      await new Promise((r) => { waiters.push(r); setTimeout(r, 100); });
    }
  };
  s.count = (type) => frames.filter((x) => x.type === type).length;
  s.send = (msg) => ws.send(JSON.stringify(msg));
  s.close = () => { ws.close(); return s.done; };
  return new Promise((resolve) => {
    ws.on('open', () => resolve(s));
    ws.on('unexpected-response', (_req, res) => { s.status = res.statusCode; s.closed = { code: 0 }; resolve(s); });
    ws.on('error', () => { if (s.status === 101) s.status = 0; resolve(s); });
  });
}
const subscribed = async (topics, opts = {}) => {
  const s = await open(opts);
  assert(s.status === 101, `the upgrade was answered ${s.status}`);
  await s.next('hello');
  s.send({ type: 'visible', visible: opts.visible ?? true });
  s.send({ type: 'subscribe', topics });
  return s;
};
const grant = async (keys) => { const r = await call(`/api/permissions/users/${USER}`, { method: 'PUT', body: { permissions: keys } }); eq(r.status, 200, r.text); };
const queueReads = async () => (await (await fetch(`${ARR}/__seen`)).json()).filter((x) => x.path.endsWith('/queue')).length;
const sessionsReads = async () => (await (await fetch(`${JF}/qa/asked`)).json()).asked;
const keysOf = (sessions) => sessions.map((x) => x.key).sort();

section('The live channel: who may open it');

await check('a tab of finstats opens it with its session cookie, and is told which topics it may have', async () => {
  const s = await open();
  eq(s.status, 101);
  const hello = await s.next('hello');
  eq(hello.v, 1); eq(hello.topics, ['now_playing', 'downloads', 'summary']);
  await s.close();
});

await check('another site cannot open it with the cookie a browser would attach', async () => {
  const s = await open({ origin: 'https://evil.example' });
  eq(s.status, 403, 'a cross-site upgrade');
  const behind = await open({ origin: 'https://evil.example', headers: { 'X-Forwarded-Host': 'evil.example' } });
  eq(behind.status, 403, 'X-Forwarded-Host vouches for nobody without FINSTATS_TRUST_PROXY');
});

// Found on a real server: Traefik writes the socket's own scheme on an upgrade, and 2.3.3, which wanted the page's word for
// word, refused every page it served itself. 127.0.0.5 is the proxy this instance trusts (run.sh, live_alone).
await check('behind a proxy that says wss, the https page opens it, a plain http page does not, and a plain cookie is not taken', async () => {
  const made = await mint('live behind a proxy');
  eq(made.status, 201, made.text);
  const page = (scheme) => `${scheme}://${new URL(BASE).host}`;
  const behind = (origin, proto, as = null) => open({ as, origin, via: '127.0.0.5', headers: { 'X-Forwarded-Proto': proto, ...(as ? {} : { Authorization: `Bearer ${made.json.key}` }) } });
  try {
    for (const [origin, proto, status, what] of [
      [page('https'), 'wss', 101, 'an https page, the proxy says wss'],
      [page('https'), 'https', 101, 'an https page, the proxy says https'],
      [page('http'), 'ws', 101, 'an http page, the proxy says ws'],
      [page('http'), 'wss', 403, 'an http page on the https socket'],
      ['https://evil.example', 'wss', 403, 'another site'],
    ]) {
      const s = await behind(origin, proto);
      eq(s.status, status, what);
      if (s.status === 101) await s.close();
    }
    eq((await behind(page('https'), 'wss', 'admin')).status, 401, 'the plain cookie, which a neighbouring host can set, on https');
  } finally { await call(`/api/keys/${made.json.id}`, { method: 'DELETE' }); }
});

await check('without a credential it does not open', async () => {
  eq((await open({ as: null })).status, 401);
  eq((await open({ as: 'not-a-session' })).status, 401);
});

await check('a key opens it in the Authorization header and never in the address; a calendar key not at all', async () => {
  const full = await mint('live check');
  eq(full.status, 201, full.text);
  const cal = await mint('live calendar', { permissions: ['calendar:read'] });
  eq(cal.status, 201, cal.text);
  const header = await open({ as: null, origin: null, headers: { Authorization: `Bearer ${full.json.key}` } });
  eq(header.status, 101, 'a script with a full key');
  await header.close();
  eq((await open({ as: null, origin: null, url: `${WS}?key=${full.json.key}` })).status, 401, 'a key in the URL is no credential here');
  eq((await open({ as: null, origin: null, headers: { Authorization: `Bearer ${cal.json.key}` } })).status, 403, 'a calendar key');
  for (const k of [full.json, cal.json]) await call(`/api/keys/${k.id}`, { method: 'DELETE' });
});

await check('a key hears the topics its permissions open; changed, its open socket hears the rest, and rolled it is closed', async () => {
  const body = (permissions) => ({ name: 'live topics', permissions, people: 'everyone' });
  const k = (await call('/api/keys', { method: 'POST', body: body(['now_playing:read']) })).json;
  try {
    const s = await subscribed(['now_playing', 'summary', 'downloads'], { as: null, origin: null, headers: { Authorization: `Bearer ${k.key}` } });
    eq((await s.next('hello')).topics, ['now_playing']);
    await s.next('now_playing');
    eq(s.frames.filter((f) => f.type === 'denied').map((f) => f.topic).sort(), ['downloads', 'summary']);
    const at = s.frames.length;
    eq((await call(`/api/keys/${k.id}`, { method: 'PUT', body: body(['statistics:read']) })).status, 200);
    eq((await s.next('denied', 3000, at)).topic, 'now_playing', 'what it lost is taken away at once');
    await s.next('summary', 3000, at);
    eq((await call(`/api/keys/${k.id}/roll`, { method: 'POST' })).status, 200);
    const closed = await Promise.race([s.done, sleep(3000).then(() => null)]);
    assert(closed, 'the old secret’s socket is still open');
    eq(closed.code, 4401);
  } finally { await call(`/api/keys/${k.id}`, { method: 'DELETE' }); }
  const none = (await call('/api/keys', { method: 'POST', body: body(['activity:read']) })).json;
  eq((await open({ as: null, origin: null, headers: { Authorization: `Bearer ${none.key}` } })).status, 403, 'a key that opens none of the topics');
  await call(`/api/keys/${none.id}`, { method: 'DELETE' });
});

await check('one person holds at most twenty at once: the twenty-first is let in and their oldest is closed with 4429', async () => {
  const held = [];
  for (let i = 0; i < 20; i++) { const s = await open({ as: 'user' }); eq(s.status, 101, `connection ${i + 1}`); held.push(s); }
  const newest = await open({ as: 'user' });
  eq(newest.status, 101, 'the twenty-first');
  const closed = await Promise.race([held[0].done, sleep(3000).then(() => null)]);
  assert(closed, 'the oldest is still open');
  eq(closed.code, 4429);
  assert(held.slice(1).every((s) => !s.closed), 'only the oldest was closed');
  const other = await open();
  eq(other.status, 101, 'somebody else costs them nothing');
  await sleep(300);
  assert(held.slice(1).every((s) => !s.closed), 'somebody else opening closed one of theirs');
  await Promise.all([...held.slice(1), newest, other].map((s) => s.close()));
});

section('What it carries, and to whom');

await check('now playing on subscribing is what GET /api/now-playing answers', async () => {
  const s = await subscribed(['now_playing']);
  const f = await s.next('now_playing');
  const got = await ok('/api/now-playing');
  eq(f.v, 1);
  assert(got.sessions.length > 0, 'the pretend Jellyfin is playing something');
  eq(keysOf(f.data.sessions), keysOf(got.sessions));
  eq(f.data.sessions.map((x) => x.is_paused), got.sessions.map((x) => x.is_paused));
  // Jellyfin said who and what by its own ids; a frame, like the GET, names them as finstats keeps them.
  for (const x of [...f.data.sessions, ...got.sessions]) {
    assert(KEPT.test(x.user_id) && KEPT.test(x.item_id) && KEPT.test(x.image_item_id) && (x.series_id == null || KEPT.test(x.series_id)), `a stream names somebody or something by another id than finstats keeps: ${JSON.stringify([x.user_id, x.item_id, x.image_item_id, x.series_id])}`);
  }
  eq(f.data.sessions.map((x) => [x.user_id, x.item_id]).sort(), got.sessions.map((x) => [x.user_id, x.item_id]).sort());
  await s.close();
});

await check('a position moving on is not pushed: the page counts the clock itself', async () => {
  const s = await subscribed(['now_playing']);
  await s.next('now_playing');
  await sleep(5000);
  eq(s.count('now_playing'), 1, 'frames in five seconds of steady playing');
  await s.close();
});

await check('a pause is pushed within a few seconds, and so is the resume', async () => {
  const s = await subscribed(['now_playing']);
  await s.next('now_playing');
  await fetch(`${JF}/qa/pause?on=1`);
  try {
    const allPaused = (f) => f.data.sessions.length > 0 && f.data.sessions.every((x) => x.is_paused);
    const paused = await s.next('now_playing', 5000, 1, allPaused);
    await fetch(`${JF}/qa/pause?on=0`);
    await s.next('now_playing', 5000, s.frames.indexOf(paused) + 1, (f) => f.data.sessions.some((x) => !x.is_paused));
  } finally { await fetch(`${JF}/qa/pause?on=0`); }
  await s.close();
});

await check('a page may ask whether its connection still carries: a ping is answered at once, with nothing else', async () => {
  // A path that died silently (a laptop woken, a proxy that dropped it) closes nothing on the page's side: on a quiet
  // evening only an answer it asked for tells a live socket from a dead one.
  const s = await subscribed(['now_playing']);
  await s.next('now_playing');
  const at = s.frames.length;
  s.send({ type: 'ping' });
  await s.next('pong', 2000, at);
  eq(s.frames.slice(at).map((f) => f.type), ['pong'], 'a ping is answered with a pong alone');
  await s.close();
});

await check('a play beginning and ending reaches every open page, every time', async () => {
  // The watcher announces now playing and the status bar's count in the same instant when somebody begins or ends; a
  // page that took the count first once lost the play until something else changed.
  const film = { Id: 'qa-live-every-film', Name: 'Elephants Dream', Type: 'Movie', RunTimeTicks: 6e10, Container: 'mkv', MediaStreams: [] };
  const play = { Id: 'qa-live-every', UserId: 'b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0', UserName: 'bob', Client: 'Jellyfin Web', DeviceName: 'bob\'s laptop', DeviceId: 'qa-live-every-device',
    ApplicationVersion: '10.11.0', RemoteEndPoint: '192.168.1.10', NowPlayingItem: film, PlayState: { PositionTicks: 0, IsPaused: false, PlayMethod: 'DirectPlay' } };
  const pages = await Promise.all([0, 1, 2, 3].map((i) => subscribed(i % 2 ? ['now_playing', 'summary'] : ['now_playing'])));
  for (const p of pages) await p.next('now_playing');
  const has = (f) => f.data.sessions.some((x) => x.key.startsWith('qa-live-every'));
  try {
    for (let round = 0; round < 4; round++) {
      const at = pages.map((p) => p.frames.length);
      await fetch(`${JF}/qa/extra`, { method: 'POST', body: JSON.stringify([play]) });
      await Promise.all(pages.map((p, i) => p.next('now_playing', 4000, at[i], has).catch((e) => { throw new Error(`round ${round}, page ${i}, begun: ${e.message}`); })));
      const then = pages.map((p) => p.frames.length);
      await fetch(`${JF}/qa/extra`, { method: 'POST', body: '[]' });
      await Promise.all(pages.map((p, i) => p.next('now_playing', 4000, then[i], (f) => !has(f)).catch((e) => { throw new Error(`round ${round}, page ${i}, ended: ${e.message}`); })));
    }
  } finally {
    await fetch(`${JF}/qa/extra`, { method: 'POST', body: '[]' });
    for (const p of pages) await p.close();
  }
});

await check('a tab shown again is sent now playing at once: its clocks ran slow while the browser throttled it', async () => {
  const s = await subscribed(['now_playing']);
  await s.next('now_playing');
  s.send({ type: 'visible', visible: false });
  await sleep(1500);
  const before = s.frames.length;
  s.send({ type: 'visible', visible: true });
  await s.next('now_playing', 3000, before);
  await s.close();
});

await check('a tab shown again is told where each stream is now, not where it was when the play last changed', async () => {
  // A steady play is never pushed again (the page counts its own clock), so the value last pushed to everybody keeps the
  // position the play had when it began: a tab shown again an hour into a film had its clock set back to the start.
  const film = { Id: 'qa-live-shown-film', Name: 'Elephants Dream', Type: 'Movie', RunTimeTicks: 6e10, Container: 'mkv', MediaStreams: [] };
  const play = (s) => ({ Id: 'qa-live-shown', UserId: 'b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0', UserName: 'bob', Client: 'Jellyfin Web', DeviceName: 'bob\'s laptop', DeviceId: 'qa-live-shown-device',
    ApplicationVersion: '10.11.0', RemoteEndPoint: '192.168.1.10', NowPlayingItem: film, PlayState: { PositionTicks: s * 1e7, IsPaused: false, PlayMethod: 'DirectPlay' } });
  const t0 = Date.now();
  await fetch(`${JF}/qa/extra`, { method: 'POST', body: JSON.stringify([play(0)]) });
  const s = await subscribed(['now_playing']);
  try {
    const mine = (f) => f.data.sessions.find((x) => x.key.startsWith('qa-live-shown'));
    await s.next('now_playing', 5000, 0, mine);
    s.send({ type: 'visible', visible: false });
    // On course all the while, so nothing is pushed: Jellyfin reports the film as far along as the time gone by.
    for (let i = 0; i < 4; i++) { await sleep(2500); await fetch(`${JF}/qa/extra`, { method: 'POST', body: JSON.stringify([play(Math.round((Date.now() - t0) / 1000))]) }); }
    await sleep(1500);
    const before = s.frames.length;
    s.send({ type: 'visible', visible: true });
    const shown = mine(await s.next('now_playing', 3000, before, mine));
    const live = (await call('/api/now-playing')).json.sessions.find((x) => x.key.startsWith('qa-live-shown'));
    assert(live && Math.abs(live.position_s - shown.position_s) <= 3, `told ${shown.position_s} s where the film is at ${live && live.position_s} s`);
  } finally {
    await fetch(`${JF}/qa/extra`, { method: 'POST', body: '[]' });
    await s.close();
  }
});

await check('somebody else stopping sends nothing to a person who sees only their own streams: a frame would say when', async () => {
  await grant(['sign_in']);
  // Their own film, playing: what their page shows moves on every second (time watched), so any frame sent them differs
  // from the last, and only the rule that a frame needs news *of theirs* keeps somebody else's stop from reaching them.
  const film = { Id: 'qa-live-film', Name: 'Big Buck Bunny', Type: 'Movie', RunTimeTicks: 6e10, Container: 'mkv', MediaStreams: [{ Type: 'Video', Codec: 'h264', Width: 1920, Height: 1080, Index: 0 }] };
  const playing = (id, userId, userName, item) => ({ Id: id, UserId: userId, UserName: userName, Client: 'Jellyfin Web', DeviceName: `${userName}'s laptop`, DeviceId: `${id}-device`,
    ApplicationVersion: '10.11.0', RemoteEndPoint: '192.168.1.10', NowPlayingItem: item, PlayState: { PositionTicks: 0, IsPaused: false, PlayMethod: 'DirectPlay' } });
  const mine = playing('qa-live-own-session', USER, 'sam', film);
  // Another film: the same one would make them watch together, and bob leaving would be news of sam's own.
  const theirs = playing('qa-live-other-session', 'b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0', 'bob', { ...film, Id: 'qa-live-other-film', Name: 'Sintel' });
  const extra = (list) => fetch(`${JF}/qa/extra`, { method: 'POST', body: JSON.stringify(list) });
  const everyone = async () => (await ok('/api/now-playing')).sessions.map((x) => x.key.split(':')[0]);
  await extra([mine, theirs]);
  try {
    for (let i = 0; i < 50 && !(await everyone()).includes('qa-live-other-session'); i++) await sleep(200);
    assert((await everyone()).includes('qa-live-own-session'), 'their own film is not playing');
    const s = await subscribed(['now_playing'], { as: 'user' });
    await s.next('now_playing', 4000, 0, (f) => f.data.sessions.length === 1);
    const heard = s.count('now_playing');
    const a = await subscribed(['now_playing']);
    await a.next('now_playing');
    // Their player reports the film three seconds on, as a client does: on course, so nothing their page needs.
    await sleep(3000);
    const on = { ...mine, PlayState: { ...mine.PlayState, PositionTicks: 3e7 } };
    await extra([on, theirs]);
    await sleep(1500);
    await extra([on]);
    // An administrator's socket hears bob stop; theirs, still playing, must hear nothing of it.
    await a.next('now_playing', 5000, 1, (f) => !f.data.sessions.some((x) => x.key.startsWith('qa-live-other-session')))
      .catch(async (e) => { throw new Error(`${e.message}; GET says ${await everyone()}`); });
    await sleep(1000);
    const np = s.frames.filter((f) => f.type === 'now_playing');
    eq(np.length, heard, `frames to a person whose own streams did not change: ${JSON.stringify(np.slice(heard).map((f) => f.data.sessions))}`);
    await a.close();
    await s.close();
  } finally {
    await extra([]);
    for (let i = 0; i < 50 && (await everyone()).some((k) => k.startsWith('qa-live-')); i++) await sleep(200);
  }
});

await check('somebody without see_everyone gets their own streams only, exactly as their GET does', async () => {
  await grant(['sign_in']);
  // A film of their own beside the two that are always playing: with nothing of theirs, "every stream is their own" is said
  // of no stream at all, and is as true when the two others are sent as when they are not.
  const own = { Id: 'qa-live-mine-session', UserId: USER, UserName: 'sam', Client: 'Jellyfin Web', DeviceName: 'sam\'s laptop', DeviceId: 'qa-live-mine-device', ApplicationVersion: '10.11.0', RemoteEndPoint: '203.0.113.21',
    NowPlayingItem: { Id: 'qa-live-mine-film', Name: 'Big Buck Bunny', Type: 'Movie', RunTimeTicks: 6e10, Container: 'mkv', MediaStreams: [] }, PlayState: { PositionTicks: 0, IsPaused: false, PlayMethod: 'DirectPlay' } };
  const playing = async () => (await ok('/api/now-playing')).sessions;
  await fetch(`${JF}/qa/extra`, { method: 'POST', body: JSON.stringify([own]) });
  try {
    for (let i = 0; i < 50 && !(await playing()).some((x) => x.key.startsWith('qa-live-mine')); i++) await sleep(200);
    const everyone = await playing();
    eq([everyone.filter((x) => x.user_id === USER).length, everyone.filter(someoneElse).length >= 2], [1, true], `an administrator is not shown one stream of theirs and the others’: ${everyone.map((x) => x.user_name)}`);
    assert(everyone.find((x) => x.user_id === USER).remote_ip === '203.0.113.21', 'their address is not there for somebody who may see it');
    const s = await subscribed(['now_playing', 'summary'], { as: 'user' });
    const [np, sum] = [await s.next('now_playing'), await s.next('summary')];
    eq(keysOf(np.data.sessions), keysOf((await ok('/api/now-playing', { as: 'user' })).sessions));
    eq(np.data.sessions.map((x) => x.user_id), [USER], 'their own stream, and only it');
    assert(np.data.sessions.every((x) => x.remote_ip === null), 'no address without see_network');
    // Nobody else is in the frame by name or by id, however an id is written.
    const text = JSON.stringify(np.data);
    for (const x of everyone.filter(someoneElse)) assert(!text.includes(bare(x.user_id)) && !text.includes(`"${x.user_name}"`), `${x.user_name} is in a frame sent to somebody who sees only their own`);
    eq(sum.data.plays_total, (await ok('/api/summary', { as: 'user' })).plays_total);
    await s.close();
  } finally {
    await fetch(`${JF}/qa/extra`, { method: 'POST', body: '[]' });
    for (let i = 0; i < 50 && (await playing()).some((x) => x.key.startsWith('qa-live-mine')); i++) await sleep(200);
  }
});

await check('downloads are refused without see_downloads, and are the GET answer with it', async () => {
  await grant(['sign_in']);
  const s = await subscribed(['downloads'], { as: 'user' });
  eq((await s.next('denied')).topic, 'downloads');
  await s.close();
  await grant(['sign_in', 'see_downloads']);
  const t = await subscribed(['downloads'], { as: 'user' });
  const f = await t.next('downloads');
  const got = await ok('/api/downloads', { as: 'user' });
  eq(f.data.rows.length, got.rows.length); eq(f.data.sources, got.sources);
  await t.close();
  await grant(['sign_in']);
});

await check('a topic refused, or taken away, arrives on the same open socket once the grant is given back', async () => {
  await grant(['sign_in']);
  const s = await subscribed(['downloads'], { as: 'user' });
  eq((await s.next('denied')).topic, 'downloads');
  let at = s.frames.length;
  await grant(['sign_in', 'see_downloads']);
  eq((await s.next('downloads', 3000, at)).data.rows.length, (await ok('/api/downloads', { as: 'user' })).rows.length);
  at = s.frames.length;
  await grant(['sign_in']);
  eq((await s.next('denied', 3000, at)).topic, 'downloads');
  at = s.frames.length;
  await grant(['sign_in', 'see_downloads']);
  await s.next('downloads', 3000, at);
  await s.close();
  await grant(['sign_in']);
});

await check('taking a permission away narrows an open socket at once, not at its next reconnect', async () => {
  await grant(['sign_in', 'see_everyone']);
  const s = await subscribed(['now_playing'], { as: 'user' });
  const wide = await s.next('now_playing');
  assert(wide.data.sessions.some(someoneElse), 'with see_everyone, somebody else is playing');
  const at = s.frames.length;
  await grant(['sign_in']);
  const narrow = await s.next('now_playing', 3000, at);
  assert(narrow.data.sessions.every((x) => x.user_id === USER) && !narrow.data.sessions.some(someoneElse) && narrow.data.sessions.length < wide.data.sessions.length, 'narrowed to their own');
  await s.close();
});

await check('a restore that takes a permission away narrows an open socket at once, as a change in Settings does', async () => {
  await grant(['sign_in']);
  eq((await call('/api/backups', { method: 'POST' })).status, 202);
  eq((await waitForTask('backup')).state, 'ok');
  const [kept] = (await ok('/api/backups')).backups;
  await grant(['sign_in', 'see_everyone']);
  const s = await subscribed(['now_playing'], { as: 'user' });
  const wide = await s.next('now_playing');
  assert(wide.data.sessions.some(someoneElse), 'with see_everyone, somebody else is playing');
  const at = s.frames.length;
  eq((await call(`/api/backups/${kept.name}/restore?settings=true`, { method: 'POST' })).status, 202);
  eq((await waitForTask('restore')).state, 'ok');
  // At once, not at the connection's next half-minute re-read.
  const narrow = await s.next('now_playing', 3000, at);
  assert(narrow.data.sessions.every((x) => x.user_id === USER) && !narrow.data.sessions.some(someoneElse) && narrow.data.sessions.length < wide.data.sessions.length, 'narrowed to their own');
  await s.close();
  await grant(['sign_in']);
});

await check('a page that stops reading is let go: its connection does not wait for it for ever', async () => {
  const s = await subscribed(['now_playing', 'summary']);
  await s.next('now_playing');
  // Stop reading, and ask for everything again thousands of times: each answer is the whole state, until the socket's
  // buffers are full and finstats' next send would wait on a reader who never reads.
  // Since 2.3.3 a socket sending this fast is closed for its rate (1008) before its buffers fill, and answers come at
  // most once a second, so this now passes by the rate; `SEND_WITHIN` still bounds a send to a reader who stopped.
  s.ws._socket.pause();
  for (let i = 0; i < 20000; i++) s.send({ type: 'subscribe', topics: ['now_playing', 'summary'] });
  await sleep(15000);
  s.ws._socket.resume();
  const closed = await Promise.race([s.done, sleep(8000).then(() => null)]);
  assert(closed, 'the connection was still held after 15 s of a reader who read nothing');
  s.ws.terminate();
});

await check('a session signed out closes its sockets', async () => {
  const login = await from('127.0.0.4', '/api/auth/login', { body: { username: 'sam', password: PASSWORD } });
  eq(login.status, 200, login.text);
  const token = (String(login.headers['set-cookie']).match(/finstats_session=([hp]?[0-9a-f]+)/) || [])[1];
  const s = await subscribed(['summary'], { as: token });
  await s.next('summary');
  await call('/api/auth/logout', { as: null, method: 'POST', headers: { Cookie: `finstats_session=${token}` } });
  const closed = await Promise.race([s.done, sleep(3000).then(() => null)]);
  assert(closed, 'still open three seconds after signing out');
  eq(closed.code, 4401);
});

await check('Jellyfin disabling somebody closes their socket once finstats has read it', async () => {
  const s = await subscribed(['summary'], { as: 'user' });
  await s.next('summary');
  await fetch(`${JF}/qa/policy?name=sam&disabled=1`);
  try {
    eq((await call('/api/tasks/sync_users/run', { method: 'POST' })).status, 202);
    const closed = await Promise.race([s.done, sleep(8000).then(() => null)]);
    assert(closed, 'still open after the users read');
    eq(closed.code, 4401);
  } finally {
    await fetch(`${JF}/qa/policy?name=sam&disabled=0`);
    await call('/api/tasks/sync_users/run', { method: 'POST' });
    await sleep(1500);
  }
});

await check('a frame speaks the language of the page it goes to, as the GET it stands for does', async () => {
  // The socket's task lost the request's language, so a Norwegian page's queue was "Season 3 · 10 episodes" at every push.
  const lang = `finstats_lang=nb-NO; ${cookie('admin')}`;
  const s = await subscribed(['downloads'], { as: null, headers: { Cookie: lang } });
  const f = await s.next('downloads');
  await s.close();
  const got = await ok('/api/downloads', { headers: { Cookie: lang, 'Accept-Language': 'nb-NO' } });
  const words = (d) => d.rows.map((r) => r.sub || '');
  assert(words(got).some(Boolean), 'no download in the pretend queue has a line under its title');
  eq(words(f.data), words(got));
});

await check('a socket speaks the language of its own tab, not the one another tab chose since', async () => {
  // The cookie is every tab's: German chosen in one tab, a tab still open in Bokmål got German frames.
  const lang = `finstats_lang=de-DE; ${cookie('admin')}`;
  const s = await subscribed(['downloads'], { as: null, headers: { Cookie: lang }, url: `${WS}?lang=nb-NO` });
  const f = await s.next('downloads');
  await s.close();
  const got = await ok('/api/downloads', { headers: { Cookie: lang, 'X-FinStats-Language': 'nb-NO' } });
  const words = (d) => d.rows.map((r) => r.sub || '');
  assert(words(got).some((w) => /Sesong/.test(w)), `the page's own header did not win: ${words(got)}`);
  eq(words(f.data), words(got));
});

await check('a sign-in that makes somebody an administrator reaches their open sockets at once', async () => {
  // Signing in writes Jellyfin's fresh answer into the person's row, and every session trusts the row: a demotion
  // noticed there left their other tabs seeing everybody until the half-minute re-read.
  await grant(['sign_in']);
  const s = await subscribed(['now_playing'], { as: 'user' });
  const narrow = await s.next('now_playing');
  assert(narrow.data.sessions.every((x) => x.user_id === USER) && !narrow.data.sessions.some(someoneElse), 'without see_everyone, their own streams only');
  assert((await ok('/api/now-playing')).sessions.some(someoneElse), 'nobody else is playing, so there is nothing to widen to');
  await fetch(`${JF}/qa/policy?name=sam&admin=1`);
  try {
    const at = s.frames.length;
    const login = await from('127.0.0.5', '/api/auth/login', { body: { username: 'sam', password: PASSWORD } });
    eq(login.status, 200, login.text);
    const wide = await s.next('now_playing', 3000, at, (f) => f.data.sessions.some(someoneElse));
    assert(wide && wide.data.sessions.every((x) => KEPT.test(x.user_id)), 'never widened');
  } finally {
    await s.close();
    await fetch(`${JF}/qa/policy?name=sam&admin=0`);
    await from('127.0.0.5', '/api/auth/login', { body: { username: 'sam', password: PASSWORD } });
    await call('/api/tasks/sync_users/run', { method: 'POST' });
    await sleep(1500);
  }
});

section('What it must not cost');

await check('ten tabs listening ask Jellyfin for nothing more', async () => {
  const before = await sessionsReads(); await sleep(8000); const alone = (await sessionsReads()) - before;
  const tabs = await Promise.all(Array.from({ length: 10 }, () => subscribed(['now_playing', 'summary'])));
  const during0 = await sessionsReads(); await sleep(8000); const during = (await sessionsReads()) - during0;
  await Promise.all(tabs.map((t) => t.close()));
  assert(during <= alone + 1, `/Sessions reads in 8 s: ${alone} with no tab, ${during} with ten`);
  const status = await ok('/api/status', { as: null });
  eq(Object.keys(status).some((k) => /live|socket_count|connections/.test(k) && !/socket_(live|connected|subscribed)/.test(k)), false, '/api/status gained a count');
  return `${alone} → ${during}`;
});

await check('a visible tab on the queue keeps Sonarr and Radarr on 5 s, and ten of them on the same 5 s', async () => {
  const one = await subscribed(['downloads']);
  await one.next('downloads');
  await sleep(1000);
  const a0 = await queueReads(); await sleep(11000); const withOne = (await queueReads()) - a0;
  const ten = await Promise.all(Array.from({ length: 9 }, () => subscribed(['downloads'])));
  const b0 = await queueReads(); await sleep(11000); const withTen = (await queueReads()) - b0;
  await Promise.all([one, ...ten].map((t) => t.close()));
  assert(withOne >= 2 * 2, `queue reads in 11 s with one tab: ${withOne} (two services, every 5 s)`);
  assert(withTen <= withOne + 2, `ten tabs read more than one: ${withOne} → ${withTen}`);
  return `${withOne} → ${withTen}`;
});

await check('a hidden tab does not keep the queue fast, however long it stays open', async () => {
  const s = await subscribed(['downloads'], { visible: false });
  await s.next('downloads');
  await sleep(21000); // past WATCHING_FOR_S since anybody last looked
  const a0 = await queueReads(); await sleep(11000); const hidden = (await queueReads()) - a0;
  await s.close();
  assert(hidden <= 2, `queue reads in 11 s with only a hidden tab: ${hidden}`);
  return `${hidden}`;
});

await check('a socket sending faster than any page does is closed, and a page used as people use it never is', async () => {
  // Each message a page sends can cost a read of the database; a socket that sends them as fast as it can is closed
  // (1008) rather than keeping the server busy for minutes after it stops.
  const flood = await subscribed(['now_playing']);
  for (let i = 0; i < 400; i++) flood.send({ type: 'visible', visible: i % 2 === 0 });
  const closed = await Promise.race([flood.done, sleep(5000).then(() => null)]);
  assert(closed, 'a socket sending 400 messages at once was still open after 5 s');
  // 1008 is what FinStats sends; a client still writing its flood can see 1006 instead, since the server closes the
  // connection with those bytes unread and the close frame is lost to the reset. Either way it was let go.
  assert([1008, 1006].includes(closed.code), `closed with ${closed.code}`);
  // A tab changing page and flipping between visible and hidden every quarter of a second stays open.
  const tab = await subscribed(['now_playing']);
  for (let i = 0; i < 12; i++) {
    tab.send({ type: 'visible', visible: i % 2 === 0 });
    tab.send({ type: 'subscribe', topics: i % 3 === 0 ? ['now_playing'] : ['now_playing', 'summary'] });
    await sleep(250);
  }
  eq(tab.closed, null, `a tab used as people use it was closed: ${JSON.stringify(tab.closed)}`);
  await tab.close();
});

section('An id is Jellyfin’s own wherever it leaves finstats, and finstats’ own wherever it is kept (2.5.0)');
await check('Jellyfin was asked about nobody and nothing by an id with a server in front, in everything this stage made finstats ask', () => jellyfinWasAskedByItsOwnIds(JF, 1));
await check('after the streams, the sign-ins and the restore above, every id in the database is one finstats keeps', () => everyIdIsKept());

finish();
