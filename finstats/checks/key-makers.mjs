// Who may make which API key (2.5.0). Everybody who may sign in makes keys, and nobody makes one that holds more than they
// do: asked of every mix of permissions a person can have, with every permission a key can be given, in making one and in
// changing one, by a list written here by hand. (`grants.rs` says it too, and a check that read it there would agree with
// whatever it says.) It runs on an instance of its own or after the escalation checks, and leaves nothing behind.
import { execFileSync } from 'node:child_process';
import { check, assert, eq, call, ok, section, finish, mint } from './lib.mjs';
import { ABOUT_ALL, ADMINS, mayGive, NEEDS } from './key-needs.mjs';

const ADMIN = process.env.ADMIN_ID, USER = process.env.USER_ID;
const sql = (q) => execFileSync('sqlite3', ['-readonly', '-cmd', '.timeout 5000', process.env.QA_DB, q], { encoding: 'utf8' }).trim();
const bearer = (key) => ({ as: null, headers: { Authorization: 'Bearer ' + key } });
const grant = (id, permissions) => ok(`/api/permissions/users/${id}`, { method: 'PUT', body: { permissions } });
const defaults = (permissions) => ok('/api/permissions/defaults', { method: 'PUT', body: { permissions } });
const make = (permissions, people, as = 'user', more = {}) => call('/api/keys', { as, method: 'POST', body: { name: 'qa maker', permissions, people, ...more } });
const drop = (id, as = 'user') => call(`/api/keys/${id}`, { as, method: 'DELETE' });

const NO_SUCH = ['now_playing:edit', 'statistics:edit', 'recap:edit', 'upcoming:edit', 'calendar:edit', 'requests:edit', 'downloads:edit', 'keys:edit', 'server:edit', 'addresses:edit', 'connections:edit', 'audit:edit', 'access:edit'];
const EVERY = Object.keys(NEEDS);
const HELD = ['see_everyone', 'see_network', 'see_server', 'see_downloads', 'notify', 'manage'];
const SETS = Array.from({ length: 2 ** HELD.length }, (_, n) => HELD.filter((_, i) => n & (1 << i))).sort((a, b) => a.length - b.length);
const said = (set) => set.join('+') || 'sign in only';
/** Whether somebody holding `set` may give a key all of `permissions` over `people`'s data, and the field that says no. */
const refusal = (set, permissions, people) => {
  if (people === 'everyone' && !set.includes('see_everyone')) return 'people';
  const not = permissions.some((p) => NEEDS[p] === ADMINS || NEEDS[p].some((n) => !set.includes(n)) || (ABOUT_ALL.includes(p) && people !== 'everyone'));
  return not ? 'permissions' : null;
};
const live = () => Number(sql(`select count(*) from api_keys where user_id = '${USER}'`));
/** What is wrong with the answer to a key asked for, or nothing. */
const judged = (r, why, permissions, people) => {
  if (why) return r.status === 400 && r.json?.field === why ? null : `should be refused at ${why}: ${r.status} ${r.text.slice(0, 120)}`;
  if (![200, 201].includes(r.status)) return `should be made: ${r.status} ${r.text.slice(0, 120)}`;
  const held = JSON.stringify([...r.json.permissions].sort()), asked = JSON.stringify([...permissions].sort());
  return held !== asked || r.json.people !== people || r.json.lost.length ? `holds ${held} for ${r.json.people}, lost ${r.json.lost}; asked for ${asked} for ${people}` : null;
};

section('API keys: everybody may make one, and nobody one that holds more than they do');

const before = sql(`select permissions from user_permissions where user_id = '${USER}'`);
const usual = before ? JSON.parse(before) : ['sign_in'];
for (const k of (await ok('/api/keys', { as: 'user' })).keys) await drop(k.id);

await check('the list here names every permission there is', async () => {
  const there = (await ok('/api/keys/permissions')).groups.flatMap((g) => g.levels);
  eq(there.map((l) => l.permission).sort(), [...EVERY].sort());
  eq(there.filter((l) => l.everyone).map((l) => l.permission).sort(), [...ABOUT_ALL].sort());
});

await check('making a key: every mix of what a person holds × every permission × whose data', async () => {
  const wrong = [];
  let made = 0, refused = 0;
  for (const set of SETS) {
    await grant(USER, ['sign_in', ...set]);
    const offered = (await ok('/api/keys/permissions', { as: 'user' })).groups.flatMap((g) => g.levels).filter((l) => l.grantable).map((l) => l.permission).sort();
    const may = mayGive(set).sort();
    if (JSON.stringify(offered) !== JSON.stringify(may)) wrong.push(`${said(set)}: the form offers ${offered.filter((p) => !may.includes(p))}, and not ${may.filter((p) => !offered.includes(p))}`);
    for (const p of EVERY) for (const people of ['me', 'everyone']) {
      const why = refusal(set, [p], people);
      const r = await make([p], people);
      const bad = judged(r, why, [p], people);
      if (bad) wrong.push(`${said(set)}, ${p} for ${people}: ${bad}`);
      if (r.json?.key) { made++; await drop(r.json.id); } else refused++;
    }
  }
  assert(!wrong.length, `${wrong.length} wrong:\n${wrong.slice(0, 20).join('\n')}`);
  eq(live(), 0, 'keys left behind');
  return `${SETS.length} mixes, ${made} made, ${refused} refused`;
});

await check('changing a key: the same, so a small one cannot be edited into more', async () => {
  const wrong = [];
  let asked = 0;
  for (const set of SETS) {
    await grant(USER, ['sign_in', ...set]);
    const k = await make(['now_playing:read'], 'me');
    eq(k.status, 201, k.text);
    for (const p of EVERY) for (const people of ['me', 'everyone']) {
      const why = refusal(set, [p], people), was = sql(`select permissions || everyone from api_keys where id = ${k.json.id}`);
      const r = await call(`/api/keys/${k.json.id}`, { as: 'user', method: 'PUT', body: { name: 'qa maker', permissions: ['now_playing:read', p], people } }); asked++;
      const bad = judged(r, why, [...new Set(['now_playing:read', p])], people);
      if (bad) wrong.push(`${said(set)}, ${p} for ${people}: ${bad}`);
      if (why && sql(`select permissions || everyone from api_keys where id = ${k.json.id}`) !== was) wrong.push(`${said(set)}, ${p} for ${people}: refused, and the key is changed`);
    }
    await drop(k.json.id);
  }
  assert(!wrong.length, `${wrong.length} wrong:\n${wrong.slice(0, 20).join('\n')}`);
  return `${asked} changes`;
});

await check('a list with one permission too many is refused whole, wherever in it that one stands', async () => {
  const wrong = [];
  let made = 0, refused = 0, seed = 20261217;
  const any = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (const set of SETS) {
    await grant(USER, ['sign_in', ...set]);
    for (let i = 0; i < 24; i++) {
      const people = set.includes('see_everyone') && any(2) ? 'everyone' : 'me';
      const fits = EVERY.filter((p) => !refusal(set, [p], people));
      const list = fits.filter(() => any(3) === 0);
      if (i % 2) list.splice(any(list.length + 1), 0, EVERY[any(EVERY.length)]);
      // Edit holds read with it, so the answer names the higher one alone.
      const asked = [...new Set(list)];
      if (!asked.length) continue;
      const kept = asked.filter((p) => !(p.endsWith(':read') && asked.includes(p.replace(':read', ':edit'))));
      const r = await make(list, people);
      const bad = judged(r, refusal(set, asked, people), kept, people);
      if (bad) wrong.push(`${said(set)}, [${list}] for ${people}: ${bad}`);
      if (r.json?.key) { made++; await drop(r.json.id); } else refused++;
    }
  }
  assert(!wrong.length, `${wrong.length} wrong:\n${wrong.slice(0, 20).join('\n')}`);
  assert(made > 200 && refused > 200, `${made} made and ${refused} refused prove little`);
  return `${made} made, ${refused} refused`;
});

await check('an administrator may give every permission there is, and one that does not exist is nobody’s to give', async () => {
  const wrong = [];
  for (const p of EVERY) for (const people of ['me', 'everyone']) {
    const r = await make([p], people, 'admin');
    const bad = judged(r, ABOUT_ALL.includes(p) && people === 'me' ? 'permissions' : null, [p], people);
    if (bad) wrong.push(`${p} for ${people}: ${bad}`);
    if (r.json?.key) await drop(r.json.id, 'admin');
  }
  for (const p of [...NO_SUCH, 'admin', 'admin:read', '*', '*:*', 'activity', 'activity:', ':read', 'activity:admin', 'ACTIVITY:READ', 'activity:read ', 'activity:read,backups:edit', 'activity:read\u0000', 'manage', 'see_everyone', 'sign_in', 'full'])
    for (const as of ['admin', 'user']) {
      const r = await make([p], 'me', as);
      if (r.status !== 400) { wrong.push(`${JSON.stringify(p)} as ${as} → ${r.status} ${r.text.slice(0, 90)}`); if (r.json?.id) await drop(r.json.id, as); }
    }
  assert(!wrong.length, wrong.join('\n'));
});

await check('what everybody is given by default counts as one’s own, and stops counting when it is taken back', async () => {
  const had = (await ok('/api/permissions')).defaults;
  await grant(USER, ['sign_in']);
  const wrong = [];
  try {
    for (const held of HELD) {
      await defaults([held]);
      for (const p of EVERY.filter((x) => NEEDS[x] !== ADMINS && NEEDS[x].length)) {
        const people = ABOUT_ALL.includes(p) && held === 'see_everyone' ? 'everyone' : 'me';
        const r = await make([p], people), bad = judged(r, refusal([held], [p], people), [p], people);
        if (bad) wrong.push(`${held} by default, ${p}: ${bad}`);
        if (r.json?.key) await drop(r.json.id);
      }
      await defaults(had);
      const after = await make([EVERY.find((x) => NEEDS[x].includes?.(held) && NEEDS[x].length === 1) || 'now_playing:read'], held === 'see_everyone' ? 'everyone' : 'me');
      if (after.status !== 400) wrong.push(`${held} taken back from everybody still makes a key: ${after.status}`);
    }
  } finally { await defaults(had); }
  assert(!wrong.length, wrong.join('\n'));
});

await check('a key made in good faith: each permission taken from its maker stops it at once, says so, and given back it works again', async () => {
  const api = await ok('/api/openapi.json');
  const wrong = [];
  let tried = 0;
  for (const p of EVERY.filter((x) => NEEDS[x] !== ADMINS && NEEDS[x].length && x.endsWith(':read'))) {
    const path = Object.entries(api.paths).find(([path, ops]) => !path.includes('{') && ops.get && [ops.get['x-finstats-permission']].flat().length === 1 && ops.get['x-finstats-permission'] === p)?.[0];
    const people = ABOUT_ALL.includes(p) ? 'everyone' : 'me';
    await grant(USER, ['sign_in', ...NEEDS[p]]);
    const k = await make([p], people);
    eq(k.status, 201, `${p}: ${k.text}`);
    if (path) { tried++; const r = await call('/api' + path, bearer(k.json.key)); if ([401, 403].includes(r.status)) wrong.push(`${p}: /api${path} refuses it while its maker holds everything: ${r.status} ${r.text.slice(0, 100)}`); }
    for (const taken of NEEDS[p]) {
      await grant(USER, ['sign_in', ...NEEDS[p].filter((x) => x !== taken)]);
      const now = (await ok('/api/keys', { as: 'user' })).keys.find((x) => x.id === k.json.id);
      if (!now.lost.includes(p) && !(taken === 'see_everyone' && now.lost.includes('everyone'))) wrong.push(`${p} without ${taken}: the list does not say it lies idle (${now.lost})`);
      if (path) { const r = await call('/api' + path, bearer(k.json.key)); if (r.status !== 403) wrong.push(`${p} without ${taken}: /api${path} → ${r.status}`); }
      const again = await call(`/api/keys/${k.json.id}`, { as: 'user', method: 'PUT', body: { name: 'qa maker', permissions: [p], people } });
      if (again.status !== 400) wrong.push(`${p} without ${taken}: saving the key again as it was → ${again.status}`);
      await grant(USER, ['sign_in', ...NEEDS[p]]);
    }
    if (path) { const r = await call('/api' + path, bearer(k.json.key)); if ([401, 403].includes(r.status)) wrong.push(`${p}: given back, /api${path} → ${r.status}`); }
    await drop(k.json.id);
  }
  assert(!wrong.length, wrong.join('\n'));
  assert(tried >= 7, `only ${tried} permissions were tried on a page`);
  return `${tried} permissions on a page of their own`;
});

await check('with the most a person may give it, a key is never told more than they are themselves, for every mix', async () => {
  const api = await ok('/api/openapi.json');
  const id = (q) => sql(q).split('\n')[0];
  const REAL = { '/activity/{id}': id(`select id from playbacks where user_id <> '${USER}' and active = 0 and deleted_at is null order by id desc limit 1`), '/users/{id}': ADMIN, '/users/{id}/shows': ADMIN, '/users/{id}/timeline': ADMIN,
    '/items/{id}': id(`select coalesce(series_id, item_id) from playbacks where user_id = '${ADMIN}' and coalesce(series_id, item_id) in (select id from items where removed = 0) limit 1`), '/libraries/{id}': id('select id from libraries where removed = 0'), '/libraries/{id}/titles': id('select id from libraries where removed = 0'), '/people/{id}': id('select person_id from item_people') };
  const reads = Object.entries(api.paths).filter(([p, ops]) => ops.get && ops.get.security?.some((s) => 'key' in s) && !['/live', '/calendar.ics', '/keys/verify', '/keys', '/recap/cards/{chapter}', '/keys/permissions'].includes(p) && (!p.includes('{') || REAL[p])).map(([p]) => p);
  // Without what moves by itself between two requests.
  const MOVES = /^(fetched_at|at|now|generated_at|position_s|watched_s|progress|active_sessions|uptime_s|last_used_at|last_poll_at|size_bytes|checked_at|eta_s|rate)$/;
  const steady = (t) => JSON.parse(t, (key, v) => (MOVES.test(key) ? undefined : v));
  /** Every leaf of an answer, as "where: what". */
  const leaves = (v, at = '', out = new Set()) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) leaves(x, `${at}.${Array.isArray(v) ? '' : k}`, out); else if (v !== null && v !== false && v !== 0 && v !== '') out.add(`${at}: ${v}`); return out; };
  const wrong = new Map();
  let asked = 0;
  for (const set of SETS) {
    await grant(USER, ['sign_in', ...set]);
    const people = set.includes('see_everyone') ? 'everyone' : 'me';
    const all = EVERY.filter((p) => !refusal(set, [p], people));
    const k = await make(all, people);
    eq(k.status, 201, `${said(set)}: ${k.text}`);
    for (const p of reads) {
      const path = '/api' + p.replace(/\{[a-z_]+\}/, () => REAL[p]) + (p === '/search' ? '?q=a' : ['/activity', '/users', '/stats/overview', '/stats/top'].includes(p) ? '?days=0' : '');
      // A play that runs moves its minutes between two requests, so what differs is asked again: what the key is told more
      // of is told it every time.
      let key, more = [];
      for (let look = 0; look < 5; look++) {
        key = await call(path, bearer(k.json.key));
        const own = await call(path, { as: 'user' }); asked++;
        if (key.status !== 200) { more = []; break; }
        if (own.status !== 200) { more = [`it opens, and answers its maker ${own.status}`]; break; }
        if (key.text === own.text || !key.json) { more = []; break; }
        const mine = leaves(steady(own.text));
        more = [...leaves(steady(key.text))].filter((l) => !mine.has(l));
        if (!more.length) break;
      }
      if (more.length) wrong.set(`${p} tells the key more: ${more.slice(0, 3).join(' | ').slice(0, 200)}`, said(set));
      if (key.status >= 500) wrong.set(`${p} → ${key.status}`, said(set));
    }
    await drop(k.json.id);
  }
  assert(!wrong.size, [...wrong].map(([w, s]) => `${w}  (holding ${s})`).slice(0, 25).join('\n'));
  return `${SETS.length} mixes × ${reads.length} reads, ${asked} pairs`;
});

await check('what a key was not given is gone from what it reads: no address without Addresses, no file’s path without Server', async () => {
  const api = await ok('/api/openapi.json');
  await grant(USER, ['sign_in', ...HELD]);
  const play = sql(`select id from playbacks where remote_ip is not null and remote_ip <> '' and user_id <> '${USER}' and active = 0 and deleted_at is null order by id desc limit 1`), film = sql("select id from items where type = 'Movie' and path is not null and path <> '' and removed = 0 limit 1");
  const REAL = { '/activity/{id}': play, '/items/{id}': film, '/users/{id}': ADMIN, '/users/{id}/timeline': ADMIN };
  const KINDS = [['addresses:read', /\b(?:203\.0\.113|198\.51\.100|192\.168\.\d+|10\.\d+\.\d+)\.\d+\b/], ['server:read', /"path":"\/[^"]+"/]];
  const wrong = [], seen = {};
  for (const [about, shape] of KINDS) for (const [path, ops] of Object.entries(api.paths)) {
    const needs = [ops.get?.['x-finstats-permission']].flat().filter(Boolean);
    if (!needs.length || (path.includes('{') && !REAL[path]) || NEEDS[needs[0]] === ADMINS || path === '/calendar.ics') continue;
    // Whose own business it is: Security is a page of addresses, and the server's pages are about the server.
    if ((about === 'addresses:read' && /^security:/.test(needs[0])) || (about === 'server:read' && /^(server|health):/.test(needs[0])) || needs.includes(about)) continue;
    const url = '/api' + path.replace('{id}', REAL[path]) + (path === '/search' ? '?q=a' : '?days=0');
    for (const more of [[], [about]]) {
      const k = await make([needs[0], ...more], 'everyone');
      eq(k.status, 201, `${needs[0]}: ${k.text}`);
      const r = await call(url, bearer(k.json.key));
      const text = r.text.replace(/"example":"[^"]*"/g, '');     // a field's example is nobody's address
      if (shape.test(text)) { if (more.length) seen[about] = (seen[about] || 0) + 1; else wrong.push(`${path} with ${needs[0]} alone: ${shape.exec(text)[0]}`); }
      await drop(k.json.id);
    }
  }
  assert(!wrong.length, wrong.join('\n'));
  for (const [about] of KINDS) assert(seen[about] >= 1, `with ${about} nothing showed any either, so this proves nothing`);
  return Object.entries(seen).map(([k, n]) => `${n} pages with ${k}`).join(', ');
});

await check('a form that claims to be more than its sender, or says a thing twice, makes nothing more', async () => {
  await grant(USER, ['sign_in']);
  const wrong = [];
  // As bytes: `call` writes a body out itself, and these are not what it would write.
  const raw = (body) => call('/api/keys', { as: 'user', method: 'POST', body: new TextEncoder().encode(body), headers: { 'Content-Type': 'application/json' } });
  const claims = { user_id: ADMIN, user: ADMIN, owner: ADMIN, is_admin: true, admin: true, maker_admin: 1, perms: { manage: true }, everyone: true, grant: { everyone: true }, id: 1, token_hash: 'x', created_at: 1, lost: [] };
  const r = await make(['now_playing:read'], 'me', 'user', claims);
  eq([r.status, r.json.people, r.json.permissions, r.json.user_id], [201, 'me', ['now_playing:read'], USER]);
  eq(sql(`select user_id || everyone || permissions from api_keys where id = ${r.json.id}`), `${USER}0["now_playing:read"]`);
  await drop(r.json.id);
  for (const [what, body] of [
    ['people twice', '{"name":"x","permissions":["now_playing:read"],"people":"me","people":"everyone"}'],
    ['permissions twice', '{"name":"x","permissions":["now_playing:read"],"permissions":["backups:edit"],"people":"me"}'],
    ['people as a list', '{"name":"x","permissions":["now_playing:read"],"people":["everyone"]}'],
    ['people as true', '{"name":"x","permissions":["now_playing:read"],"people":true}'],
    ['people in capitals', '{"name":"x","permissions":["now_playing:read"],"people":"EVERYONE"}'],
    ['no people', '{"name":"x","permissions":["now_playing:read"]}'],
    ['permissions as text', '{"name":"x","permissions":"backups:edit","people":"me"}'],
    ['permissions nested', '{"name":"x","permissions":[["backups:edit"]],"people":"me"}'],
    ['permissions as an object', '{"name":"x","permissions":{"backups:edit":true},"people":"me"}'],
    ['a permission escaped', '{"name":"x","permissions":["\\u0062ackups:edit"],"people":"me"}'],
    ['nothing asked for', '{"name":"x","permissions":[],"people":"me"}'],
    ['not an object', '["backups:edit"]'],
  ]) {
    const a = await raw(body);
    if (a.status < 400 || a.status >= 500) wrong.push(`${what} → ${a.status} ${a.text.slice(0, 100)}`);
  }
  eq(live(), 0, 'a refused form left a key');
  assert(!wrong.length, wrong.join('\n'));
});

await check('somebody else’s key is not theirs to read, change, roll or revoke, and a template opens nothing', async () => {
  await grant(USER, ['sign_in', ...HELD]);
  const theirs = await mint('qa admins own', { permissions: ['now_playing:read'], people: 'everyone' });
  try {
    const all = (await ok('/api/keys', { as: 'user' })).keys;
    assert(!all.some((k) => k.id === theirs.json.id || k.user_id !== USER), 'somebody else’s key is listed');
    const body = { name: 'mine now', permissions: ['backups:edit'], people: 'everyone' };
    eq((await call(`/api/keys/${theirs.json.id}`, { as: 'user', method: 'PUT', body })).status, 404);
    eq((await call(`/api/keys/${theirs.json.id}/roll`, { as: 'user', method: 'POST', body: {} })).status, 404);
    eq((await call(`/api/keys/${theirs.json.id}`, { as: 'user', method: 'DELETE' })).status, 404);
    eq((await call('/api/keys/verify', bearer(theirs.json.key))).json.user.id, ADMIN, 'and it still works');
  } finally { await drop(theirs.json.id, 'admin'); }
  // A template may list what its owner may not give (the owner’s rule); the key made from it may not.
  const t = await call('/api/keys/templates', { as: 'user', method: 'POST', body: { name: 'qa too much', permissions: ['backups:edit', 'audit:read'], people: 'everyone' } });
  eq(t.status, 201, t.text);
  const r = await make(t.json.permissions, t.json.people);
  await call(`/api/keys/templates/${t.json.id}`, { as: 'user', method: 'DELETE' });
  eq([r.status, r.json.field], [400, 'permissions']);
});

await check('only a signed-in person makes one: not a stranger, not a key however strong, not an address', async () => {
  const strong = await mint('qa strongest', { permissions: EVERY, people: 'everyone' });
  eq(strong.status, 201, strong.text);
  const body = { name: 'x', permissions: ['now_playing:read'], people: 'me' };
  try {
    eq((await call('/api/keys', { as: null, method: 'POST', body })).status, 401);
    eq((await call('/api/keys', { ...bearer(strong.json.key), method: 'POST', body })).status, 403);
    eq((await call(`/api/keys/${strong.json.id}`, { ...bearer(strong.json.key), method: 'PUT', body })).status, 403);
    eq((await call(`/api/keys/${strong.json.id}/roll`, { ...bearer(strong.json.key), method: 'POST', body: {} })).status, 403);
    eq((await call('/api/keys/templates', { ...bearer(strong.json.key), method: 'POST', body })).status, 403);
    assert([401, 403].includes((await call(`/api/keys?key=${strong.json.key}`, { as: null, method: 'POST', body })).status), 'a key in the address');
  } finally { await drop(strong.json.id, 'admin'); }
});

await check('a permission taken away while keys are being made leaves none that works', async () => {
  for (let round = 0; round < 6; round++) {
    await grant(USER, ['sign_in', 'manage']);
    const asking = Array.from({ length: 18 }, () => make(['settings:read'], 'me'));
    const [answers] = await Promise.all([Promise.all(asking), grant(USER, ['sign_in'])]);
    for (const a of answers) {
      assert([201, 400].includes(a.status), `${a.status} ${a.text}`);
      if (a.status === 201) eq((await call('/api/settings', bearer(a.json.key))).status, 403, 'a key made in that moment reads the settings');
    }
    for (const k of (await ok('/api/keys', { as: 'user' })).keys) await drop(k.id);
  }
});

await check('twenty keys a person, also asked for all at once, and one person’s full list keeps nobody else from theirs', async () => {
  await grant(USER, ['sign_in']);
  for (const k of (await ok('/api/keys', { as: 'user' })).keys) await drop(k.id);
  const answers = await Promise.all(Array.from({ length: 60 }, () => make(['now_playing:read'], 'me')));
  eq(answers.filter((a) => a.status === 201).length, 20);
  eq(live(), 20);
  const other = await make(['now_playing:read'], 'me', 'admin');
  eq(other.status, 201, other.text);
  await drop(other.json.id, 'admin');
  for (const k of (await ok('/api/keys', { as: 'user' })).keys) await drop(k.id);
});

await grant(USER, usual.length ? usual : ['sign_in']);
eq(live(), 0);
finish();
