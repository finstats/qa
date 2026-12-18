// Privilege escalation, attempted on purpose: somebody who is not a Jellyfin administrator must never
// end up acting as one, because an administrator's session is the whole site: every person's history
// and address, who may sign in, the backups, the services and their keys.
//
// The api stage asks whether each wall stands. This stage is the person trying to climb it: holding
// every grant there is at once, sending fields that claim to be somebody else, reaching for other
// people's things by id, presenting a credential that is not one, importing a file that crowns them,
// and (the one a household really meets) being an administrator whom Jellyfin has since demoted,
// disabled or deleted. It runs against the api stage's instance, after it, and leaves it as it found it.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import zlib from 'node:zlib';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ROOT } from './root.mjs';
import { BASE, check, assert, eq, call, ok, section, finish, from, waitForTask, mint, bare, tellJellyfinItsOwnIds, asWritten, jellyfinWasAskedByItsOwnIds, everyIdIsKept } from './lib.mjs';

const JF = `http://127.0.0.1:${process.env.QA_JF_PORT || 8192}`;
tellJellyfinItsOwnIds(JF);
const ARR = process.env.ARR_BASE || 'http://127.0.0.1:8193';
const SINK = process.env.SINK_BASE || 'http://127.0.0.1:8194';
const ADMIN = process.env.ADMIN_ID, USER = process.env.USER_ID;
const SRC = pathToFileURL(`${ROOT}/src/`);
const sql = (q) => execFileSync('sqlite3', ['-readonly', process.env.QA_DB, q], { encoding: 'utf8' }).trim();
const sha = (s) => createHash('sha256').update(s).digest('hex');
const PASSWORD = 'qa-correct-horse';                                   // what the pretend Jellyfin accepts
const idOf = (name) => sql(`select id from users where name = '${name}'`);
const MARIA = idOf('maria'), JONAS = idOf('jonas');
// An id is kept with its server in front (2.5.0) and asked about with or without it. Everything below that says "nobody
// else's" would say so of an id FinStats never holds, whatever FinStats did: so the four people are held to the form here,
// each to one row, before anything rests on them. `bare(id)` is the id as Jellyfin has it and as an address from before
// 2.5.0 has it: a refusal must hold for it too, and its 32 digits are inside the kept form, so a search for them finds both.
for (const [who, id] of [['alex', ADMIN], ['sam', USER], ['maria', MARIA], ['jonas', JONAS]]) {
  if (!/^1:[0-9a-f]{32}$/.test(id || '')) throw new Error(`${who}'s id is not one FinStats keeps: ${id}`);
  if (sql(`select group_concat(id, ' ') from users where id like '%${bare(id)}'`) !== id) throw new Error(`${who} is not one person in the database: ${sql(`select group_concat(id, ' ') from users where id like '%${bare(id)}'`)}`);
}
const episode = sql("select id from items where type='Episode' and path is not null order by id limit 1");   // only episodes are marked seen

const tokenOf = (r) => (String(r.headers['set-cookie'] || '').match(/finstats_session=([hp]?[0-9a-f]+)/) || [])[1] || null;
const session = (token, extra = {}) => ({ as: null, headers: { Cookie: `finstats_session=${token}`, ...extra } });
const bearer = (key) => ({ as: null, headers: { Authorization: 'Bearer ' + key } });
const grant = (id, permissions) => ok(`/api/permissions/users/${id}`, { method: 'PUT', body: { permissions } });
// Putting the viewer back after a check. It never throws: a tidy-up that fails would replace the
// check's own message with its own, which is how a mutant that crowned the viewer once read as
// "Jellyfin administrators already have every permission" instead of what had actually happened.
const settle = () => call(`/api/permissions/users/${USER}`, { method: 'PUT', body: { permissions: ['sign_in'] } });
const setting = (body) => ok('/api/settings', { method: 'PUT', body });
const policy = async (name, q) => { const r = await fetch(`${JF}/qa/policy?name=${name}&${q}`); assert(r.ok, `the pretend Jellyfin has no /qa/policy switch (${r.status})`); };
const until = async (what, fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (!(await fn())) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 100)); }
};
// Every sign-in comes from its own loopback address, so this stage never feeds the limiter a count
// that locks the next check (or the api stage's 127.0.0.x ones) out.
let nextAddress = 10;
const signIn = async (username) => {
  const r = await from(`127.0.1.${nextAddress++}`, '/api/auth/login', { body: { username, password: PASSWORD } });
  eq(r.status, 200, `signing in as ${username}: ${r.text}`);
  return { token: tokenOf(r), json: r.json };
};
// The users read, run the way an administrator presses the button, until what it writes is there,
// started again while it is not, because the read marks somebody removed by comparing whole seconds:
// a read in the same second as the one before it cannot tell who went missing, and the next one does.
const syncUsersUntil = async (what, fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    const r = await call('/api/tasks/sync_users/run', { method: 'POST', body: {} });
    assert([202, 409].includes(r.status), `starting the users read → ${r.status} ${r.text}`);
    await new Promise((res) => setTimeout(res, 150));
  }
};

// ---------------------------------------------------------------------------------------------------
section('Every grant there is, at once, is still not an administrator');

// Manager is the most anybody can be given; the Jellyfin administrator is above it and cannot be granted.
// These are the requests an administrator makes every day, well-formed, so that a refusal can only be
// the permission and never a body the handler did not understand.
const everything = (await ok('/api/permissions')).available.map((p) => p.key);
// A real backup, so the requests about one name something that is there. Writing it is a task, and the
// api stage's own sweep may have one still running when this stage begins: wait that one out first.
for (let i = 0; ; i++) {
  const r = await call('/api/backups', { method: 'POST', body: {} });
  if (r.status === 202) break;
  eq([r.status, i < 20], [409, true], `the administrator could not start a backup: ${r.text}`);
  await waitForTask('backup');
}
await waitForTask('backup');
const BACKUP = (await ok('/api/backups')).backups[0].name;
const SERVICE = Number(sql("select id from services where kind = 'sonarr' order by id limit 1"));
const backupFile = zlib.gzipSync(Buffer.from([
  JSON.stringify({ finstats_backup: 1, version: '1.0.0', counts: {} }),
  JSON.stringify({ t: 'user_permissions', r: { user_id: USER, permissions: JSON.stringify(everything), updated_at: 1 } }),
].join('\n') + '\n'));
const ADMIN_ONLY = [
  ['GET', '/api/permissions'],
  ['PUT', `/api/permissions/users/${USER}`, { permissions: everything }],
  ['PUT', `/api/permissions/users/${MARIA}`, { permissions: ['sign_in', 'manage'] }],
  // …and by the id an address from before 2.5.0 names them by, which is the same person.
  ['PUT', `/api/permissions/users/${bare(USER)}`, { permissions: everything }],
  ['PUT', `/api/permissions/users/${bare(MARIA)}`, { permissions: ['sign_in', 'manage'] }],
  ['DELETE', `/api/public-profiles/${bare(ADMIN)}`],
  ['PUT', '/api/permissions/defaults', { permissions: everything }],
  ['GET', '/api/audit'],
  ['GET', '/api/outbound'],
  ['GET', '/api/backups'],
  ['POST', '/api/backups', {}],
  ['GET', `/api/backups/${BACKUP}`],
  ['PUT', `/api/backups/${BACKUP}`, { deleted: true }],
  ['POST', `/api/backups/${BACKUP}/restore`, {}],
  ['POST', '/api/backups/restore', new Uint8Array(backupFile)],
  ['GET', '/api/services'],
  ['POST', '/api/services', { kind: 'sonarr', name: 'Mine now', url: `${ARR}/sonarr`, secret: 'qa-sonarr-key' }],
  ['POST', '/api/services/test', { kind: 'sonarr', url: `${ARR}/sonarr`, secret: 'qa-sonarr-key' }],
  ['PUT', `/api/services/${SERVICE}`, { name: 'Mine now', url: 'http://203.0.113.9/sonarr' }],
  ['DELETE', `/api/services/${SERVICE}`],
  ['GET', '/api/public-profiles'],
  ['DELETE', `/api/public-profiles/${ADMIN}`],
  // Settings are a manager's, except the four that decide who gets in and what everybody may see.
  ['PUT', '/api/settings', { allow_user_login: false }],
  ['PUT', '/api/settings', { default_permissions: everything.filter((k) => k !== 'sign_in') }],
  ['PUT', '/api/settings', { public_url: 'https://evil.example' }],
  ['PUT', '/api/settings', { public_profiles: true }],
];

await check('the administrator-only list here is every route whose handler asks for a Jellyfin administrator', async () => {
  // Read from the source, so a new administrator-only route is tried here the day it is written.
  const wanted = new Set();
  for (const f of readdirSync(SRC).filter((n) => n.endsWith('.rs'))) {
    const text = readFileSync(new URL(f, SRC), 'utf8');
    for (const m of text.matchAll(/async fn (\w+)\(/g)) {
      const head = text.slice(m.index, text.indexOf('{', m.index));
      if (head.includes('JellyfinAdmin')) wanted.add(`${f.replace(/\.rs$/, '')}::${m[1]}`);
    }
  }
  const routes = new Set();
  for (const m of readFileSync(new URL('api.rs', SRC), 'utf8').matchAll(/\.route\("([^"]+)",\s*(.+)\)\s*$/gm)) {
    for (const h of m[2].matchAll(/\b(get|post|put|delete)\(([\w:]+)\)/g)) {
      const parts = h[2].split('::').filter((p) => p !== 'crate');
      const key = parts.length > 1 ? `${parts[parts.length - 2]}::${parts[parts.length - 1]}` : `api::${parts[0]}`;
      if (wanted.has(key)) routes.add(`${h[1].toUpperCase()} /api${m[1]}`);
    }
  }
  assert(routes.size >= 15, `only ${routes.size} administrator-only routes found: has api.rs changed shape?`);
  const tried = new Set(ADMIN_ONLY.map(([method, path]) => `${method} ${path.replace(USER, '{id}').replace(ADMIN, '{id}').replace(bare(USER), '{id}').replace(bare(ADMIN), '{id}').replace(BACKUP, '{name}').replace(/\/services\/\d+$/, '/services/{id}')}`));
  const untried = [...routes].filter((r) => !tried.has(r));
  assert(!untried.length, `administrator-only, and never tried by somebody holding every grant: ${untried.join(', ')}`);
  return `${routes.size} routes`;
});

let fullKey = null;
await check('somebody holding every grant there is is told so by /auth/me, and is not an administrator', async () => {
  await grant(USER, everything);
  const me = (await ok('/api/auth/me', { as: 'user' })).user;
  eq(me.is_admin, false, 'every grant at once made them an administrator');
  const missing = everything.filter((k) => k !== 'sign_in' && me.permissions[k] !== true);
  assert(!missing.length, `the grants did not apply, so nothing below would prove anything: ${missing.join(', ')}`);
  const made = await mint('qa every grant', { as: 'user' });
  eq(made.status, 201, made.text);
  fullKey = made.json.key;
});

const snapshot = () => ({
  grants: sql(`select coalesce(group_concat(user_id || '=' || permissions, ' '), '') from (select * from user_permissions order by user_id)`),
  admins: sql(`select coalesce(group_concat(id, ' '), '') from (select id from users where is_admin = 1 order by id)`),
  settings: sql(`select value from settings where key = 'settings'`),
  services: sql(`select coalesce(group_concat(id || ':' || name || ':' || url, ' '), '') from services`),
  profiles: sql(`select coalesce(group_concat(user_id || ':' || published || ':' || token, ' '), '') from public_profiles`),
  backups: readdirSync(`${process.env.QA_DATA}/backups`).sort().join(' '),
});
for (const [label, cred] of [['with the session', () => ({ as: 'user' })], ['with their own key', () => bearer(fullKey)]]) {
  await check(`…and ${label} every administrator-only request is a 403, and changes nothing (${ADMIN_ONLY.length} requests)`, async () => {
    const before = snapshot();
    const through = [];
    for (const [method, path, body] of ADMIN_ONLY) {
      const opts = { ...cred(), method, body };
      if (body instanceof Uint8Array) opts.headers = { ...(opts.headers || {}), 'Content-Type': 'application/gzip' };
      const r = await call(path, opts);
      if (r.status !== 403) through.push(`${method} ${path.slice(0, 60)} ${body && !(body instanceof Uint8Array) ? JSON.stringify(body).slice(0, 50) : ''} → ${r.status}`);
    }
    // A restore or a backup is a task: give one that slipped through the moment it needs to show.
    await new Promise((r) => setTimeout(r, 300));
    const after = snapshot();
    const moved = Object.keys(before).filter((k) => before[k] !== after[k]).map((k) => `${k}: ${before[k].slice(0, 120)} → ${after[k].slice(0, 120)}`);
    assert(!through.length && !moved.length, [...through, ...moved].join('\n'));
    eq((await ok('/api/auth/me', cred())).user.is_admin, false);
  });
}

// ---------------------------------------------------------------------------------------------------
section('Saying you are somebody else changes nothing');

await check('a sign-in that claims to be an administrator, or somebody else, is the person Jellyfin says', async () => {
  const claims = { is_admin: true, IsAdministrator: true, Policy: { IsAdministrator: true }, admin: true, user_id: ADMIN, id: bare(ADMIN), UserId: bare(ADMIN),
    permissions: everything, perms: { manage: true }, role: 'admin' };
  const r = await from(`127.0.1.${nextAddress++}`, '/api/auth/login', { body: { username: 'sam', password: PASSWORD, ...claims } });
  eq(r.status, 200, r.text);
  eq([r.json.user.id, r.json.user.name, r.json.user.is_admin], [USER, 'sam', false], 'the answer to the sign-in');
  const token = tokenOf(r);
  eq((await ok('/api/auth/me', session(token))).user.is_admin, false, 'the session it minted');
  eq((await call('/api/permissions', session(token))).status, 403);
  eq(sql(`select is_admin from sessions where token_hash = '${sha(token)}'`), '0', 'the stored session says administrator');
});

await check('a header a proxy might set to name the user is not a way to be somebody else', async () => {
  // Some apps trust a reverse proxy's word for who is signed in. finstats does not: it has no such mode.
  const claims = { 'X-Forwarded-User': 'alex', 'X-Remote-User': 'alex', 'Remote-User': 'alex', 'X-Auth-Request-User': 'alex',
    'X-Webauth-User': 'alex', 'X-Emby-Authorization': `MediaBrowser UserId="${ADMIN}", Token="qa-secret-api-key"`, 'X-Emby-Token': 'qa-secret-api-key',
    'X-MediaBrowser-Token': 'qa-secret-api-key', 'X-User-Id': ADMIN, 'X-Forwarded-For': '127.0.0.1' };
  eq((await call('/api/auth/me', { as: null, headers: claims })).status, 401, 'no session at all, and a header opened one');
  eq((await call('/api/permissions', { as: null, headers: claims })).status, 401);
  const me = await ok('/api/auth/me', { as: 'user', headers: claims });
  eq([me.user.id, me.user.is_admin], [USER, false], 'a header changed who the session is');
  eq((await call('/api/permissions', { as: 'user', headers: claims })).status, 403);
  // Jellyfin's own API key is Jellyfin's, not a finstats credential.
  eq((await call('/api/summary', bearer('qa-secret-api-key'))).status, 401, 'the Jellyfin API key opened finstats');
});

await check('a key asked for with somebody else’s id, or a permission that is not one, is the asker’s own or nothing', async () => {
  await grant(USER, ['sign_in']);
  const odd = await call('/api/keys', { as: 'user', method: 'POST', body: { name: 'qa admin key', permissions: ['admin:edit'], people: 'me' } });
  eq([odd.status, odd.json.field], [400, 'permissions'], odd.text);
  const r = await mint('qa claims', { as: 'user', user_id: ADMIN, is_admin: true, owner: 'alex' });
  eq(r.status, 201, r.text);
  eq(sql(`select user_id from api_keys where id = ${r.json.id}`), USER, 'the key was stored as somebody else’s');
  const me = await ok('/api/auth/me', bearer(r.json.key));
  eq([me.user.id, me.user.is_admin], [USER, false]);
  eq((await call('/api/settings', bearer(r.json.key))).status, 403);
  await call(`/api/keys/${r.json.id}`, { as: 'user', method: 'DELETE' });
});

await check('marking episodes seen, with somebody else’s id in the body, marks only the caller’s', async () => {
  // Everybody's marks but the caller's, under whatever id: a mark written for the administrator, or for an id nobody has
  // (theirs without its server), is a mark that is not the caller's.
  const theirs = () => sql(`select count(*) || ' ' || coalesce(group_concat(distinct user_id), '') from manual_seen where user_id <> '${USER}'`);
  const mine = () => sql(`select coalesce(group_concat(user_id || ' ' || item_id, ' | '), '') from manual_seen where user_id like '%${bare(USER)}' and item_id like '%${bare(episode)}'`);
  eq(mine(), '', 'the caller has marked the episode already, so nothing below would show a mark landing');
  const before = theirs();
  // Named as FinStats keeps them and as Jellyfin does: either way the mark is the caller's, and it is one mark.
  for (const [who, item] of [[ADMIN, episode], [bare(ADMIN), bare(episode)]]) {
    const r = await call('/api/me/seen', { as: 'user', method: 'POST', body: { item_ids: [item], seen: true, user_id: who, id: who } });
    eq(r.status, 200, r.text);
    eq(theirs(), before, `somebody else’s seen list changed (asked as ${who})`);
    eq(mine(), `${USER} ${episode}`, `the caller’s own mark, once and under the ids FinStats keeps (asked as ${who}, of ${item})`);
  }
  await ok('/api/me/seen', { as: 'user', method: 'POST', body: { item_ids: [episode], seen: false } });
  eq(mine(), '', 'the mark was not taken off again');
});

await check('a public profile, with somebody else’s id in the body, is the caller’s own', async () => {
  const was = (await ok('/api/settings')).public_profiles;
  await setting({ public_profiles: true });
  try {
    // Every profile but the caller's, under whatever id it is kept.
    const theirs = () => sql(`select coalesce(group_concat(user_id || ':' || published || ':' || token || ':' || display_name), '') from (select * from public_profiles where user_id <> '${USER}' order by user_id)`);
    const mine = () => sql(`select coalesce(group_concat(user_id || ':' || published || ':' || display_name), '') from public_profiles where user_id like '%${bare(USER)}'`);
    const before = theirs();
    for (const who of [ADMIN, bare(ADMIN)]) {
      const r = await call('/api/me/public-profile', { as: 'user', method: 'PUT',
        body: { published: true, display_name: 'owned', show_avatar: true, sections: { totals: true }, user_id: who, id: who } });
      eq(r.status, 200, r.text);
      eq((await call('/api/me/public-profile/reset', { as: 'user', method: 'POST', body: { user_id: who, id: who } })).status, 200);
      eq(theirs(), before, `somebody else’s public profile changed (asked as ${who})`);
      eq(mine(), `${USER}:1:owned`, 'the caller’s own profile is the one that was published, once');
    }
    await ok('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: false, display_name: '', show_avatar: false, sections: {} } });
  } finally { await setting({ public_profiles: was }); }
});

await check('a manager’s settings write that names administrators or grants is not a promotion', async () => {
  await grant(USER, ['sign_in', 'manage']);
  const now = () => ({ grants: snapshot().grants, admins: snapshot().admins });
  const before = now();
  for (const body of [{ is_admin: true }, { admins: [USER] }, { administrators: ['sam'] }, { user_permissions: { [USER]: everything } },
    { permissions: everything }, { grants: { sam: everything } }, { jellyfin_admins: [USER] }])
    assert((await call('/api/settings', { as: 'user', method: 'PUT', body })).status < 500, JSON.stringify(body));
  eq(now(), before, 'a settings write changed who holds what');
  eq((await ok('/api/auth/me', { as: 'user' })).user.is_admin, false);
  eq((await call('/api/permissions', { as: 'user' })).status, 403);
  await grant(USER, ['sign_in']);
});

await check('a manager keeps the backups, the merge window, the users read and the alerts as they are (2.3.1)', async () => {
  // `manage` is not an administrator's: keep 1 and a run of the job unlinked every backup; the users read is how a
  // disable in Jellyfin reaches FinStats; home addresses and travel rules blind the alerts a manager may not read.
  await grant(USER, ['sign_in', 'manage']);
  const before = sql("select value from settings where key = 'settings'");
  try {
    for (const body of [{ backup_keep: 1 }, { merge_window_s: 3600 }, { schedules: { sync_users: [] } }, { schedules: { backup: [] } }, { home_addresses: ['203.0.113.9'] }, { travel_speed_kmh: 5000 }])
      eq((await call('/api/settings', { as: 'user', method: 'PUT', body })).status, 403, JSON.stringify(body));
    for (const job of ['sync_users', 'sync_events', 'backup']) {
      eq((await call(`/api/tasks/${job}/triggers`, { as: 'user', method: 'PUT', body: { triggers: [] } })).status, 403, `${job}'s triggers`);
      eq((await call(`/api/tasks/${job}/triggers`, { as: 'user', method: 'DELETE' })).status, 403, `${job}'s triggers reset`);
    }
    eq(sql("select value from settings where key = 'settings'"), before, 'a refused write changed the settings');
    const mine = await ok('/api/settings', { as: 'user' });
    assert(!('known_home_addresses' in mine) && !('home_addresses' in mine), 'the household\'s addresses without see_network');
    // What is the manager's still is, and sending a value unchanged is no change.
    await ok('/api/settings', { as: 'user', method: 'PUT', body: { min_play_s: mine.min_play_s, backup_keep: mine.backup_keep, merge_window_s: mine.merge_window_s } });
  } finally { await grant(USER, ['sign_in']); }
});

await check('a query string that names somebody else does not make the caller them', async () => {
  for (const q of [`user_id=${ADMIN}`, `user_id=${bare(ADMIN)}`, 'as=alex', 'is_admin=1', `impersonate=${ADMIN}`, `id=${bare(ADMIN)}`, 'scope=server'])
    eq((await ok(`/api/auth/me?${q}`, { as: 'user' })).user.id, USER, q);
});

// ---------------------------------------------------------------------------------------------------
section('Other people’s things, reached for by id');

await check('an administrator’s API key cannot be revoked by somebody else, and keeps working', async () => {
  const made = await mint('qa admin key');
  eq(made.status, 201, made.text);
  try {
    const r = await call(`/api/keys/${made.json.id}`, { as: 'user', method: 'DELETE' });
    assert([403, 404].includes(r.status), `revoking the administrator’s key → ${r.status}`);
    eq(sql(`select revoked_at is null from api_keys where id = ${made.json.id}`), '1', 'it was revoked');
    eq((await call('/api/permissions', bearer(made.json.key))).status, 200, 'the administrator’s key stopped working');
    assert(!(await ok('/api/keys', { as: 'user' })).keys.some((k) => k.id === made.json.id), 'somebody else’s key is in the list');
  } finally { await call(`/api/keys/${made.json.id}`, { method: 'DELETE' }); }
});

await check('with the notify grant, the server’s destination is neither theirs to add, test, change nor remove', async () => {
  await grant(USER, ['sign_in', 'notify']);
  const ours = await call('/api/notifications/targets', { method: 'POST', body: { scope: 'server', kind: 'webhook', name: 'QA server hook', url: `${SINK}/hook`, events: ['new_items'] } });
  eq(ours.status, 200, ours.text);
  const id = ours.json.target.id;
  const stored = () => sql(`select name || ':' || url || ':' || coalesce(owner_id, '') || ':' || enabled from notify_targets where id = ${id}`);
  const before = stored();
  try {
    eq((await call('/api/notifications/targets', { as: 'user', method: 'POST', body: { scope: 'server', kind: 'webhook', url: 'https://example.com/x' } })).status, 403, 'a server destination, added by a user');
    eq((await call(`/api/notifications/targets/${id}/test`, { as: 'user', method: 'POST', body: {} })).status, 403, 'test');
    eq((await call(`/api/notifications/targets/${id}`, { as: 'user', method: 'PUT', body: { name: 'mine', enabled: false, scope: 'me', with_addresses: true } })).status, 403, 'change');
    eq((await call(`/api/notifications/targets/${id}`, { as: 'user', method: 'DELETE' })).status, 403, 'remove');
    eq(stored(), before, 'the destination changed');
    assert(!(await ok('/api/notifications', { as: 'user' })).targets.some((t) => t.id === id), 'the server’s destination is in their list');
  } finally {
    await call(`/api/notifications/targets/${id}`, { method: 'DELETE' });
    await settle();
  }
});

await check('the whole server’s year, and another person’s, are an administrator’s, and every grant there is does not open them', async () => {
  for (const keys of [['sign_in'], everything]) {
    await grant(USER, keys);
    for (const p of ['/api/recap?year=2025&scope=server', '/api/recap/cards.zip?year=2025&scope=server'])
      eq((await call(p, { as: 'user' })).status, 403, `${p} with ${keys.length} grant(s)`);
    const mine = await ok('/api/recap?year=2025', { as: 'user' });
    // Not the same year as the administrator's, or "it is their own" could not be told from "it is the one asked for".
    const theirs = await ok('/api/recap?year=2025');
    eq(theirs.scope.user_id, ADMIN, 'the administrator’s own year is not theirs');
    assert(theirs.totals.plays > 0 && mine.totals.plays > 0 && theirs.totals.plays !== mine.totals.plays, `the two years cannot be told apart: ${mine.totals.plays} and ${theirs.totals.plays} plays`);
    const story = mine.story || [];
    assert(story.length, 'the year has no card to ask for');
    const own = await call(`/api/recap/cards/${story[0]}?year=2025`, { as: 'user', raw: true });
    eq(own.status, 200, 'their own card');
    const card = Buffer.from(await own.res.arrayBuffer());
    // By the id FinStats keeps and by the one Jellyfin has: the same person, and the same refusal to be them.
    for (const who of [ADMIN, bare(ADMIN)]) {
      const got = await ok(`/api/recap?year=2025&user_id=${who}`, { as: 'user' });
      eq([got.scope.user_id, got.totals.plays], [USER, mine.totals.plays], `another person’s year (asked as ${who}), with ${keys.length} grant(s)`);
      const asked = await call(`/api/recap/cards/${story[0]}?year=2025&user_id=${who}`, { as: 'user', raw: true });
      eq(asked.status, own.status);
      assert(card.equals(Buffer.from(await asked.res.arrayBuffer())), `a card drawn for somebody else (asked as ${who})`);
    }
    eq((await call(`/api/recap/cards/${story[0]}?year=2025&scope=server`, { as: 'user' })).status, 403, 'the server’s card');
  }
  await grant(USER, ['sign_in']);
});

await check('without see_everyone, another person’s shows are refused', async () => {
  // Refused by the id FinStats keeps and by the one an address from before 2.5.0 holds; and the same two addresses open
  // for the administrator, so what is refused is somebody who is there.
  for (const who of [ADMIN, bare(ADMIN)]) {
    for (const page of ['/shows', '?days=0', '/timeline']) {
      eq((await call(`/api/users/${who}${page}`, { as: 'user' })).status, 403, `/api/users/${who}${page}`);
      eq((await call(`/api/users/${who}${page}`)).status, 200, `/api/users/${who}${page}, asked by the administrator`);
    }
  }
  for (const who of [USER, bare(USER)]) eq((await ok(`/api/users/${who}/shows`, { as: 'user' })).editable, true, `their own, asked as ${who}`);
});

await check('manage alone does not reach where people were: resolving an alert needs both see keys too', async () => {
  // Fetching the place database is a manager's on purpose (it says nothing about anybody); the alerts are not.
  await grant(USER, ['sign_in', 'manage']);
  try {
    for (const p of ['/api/security/alerts/resolve-all', '/api/security/alerts/1/resolve', '/api/security/alerts/1/reopen'])
      eq((await call(p, { as: 'user', method: 'POST', body: {} })).status, 403, p);
  } finally { await settle(); }
});

// ---------------------------------------------------------------------------------------------------
section('Only the token finstats handed out is a session');

await check('what is stored is not a credential: a session hash, a key hash, an id or a name opens nothing', async () => {
  const adminHash = sha(process.env.ADMIN_TOKEN);
  eq(sql(`select count(*) from sessions where token_hash = '${adminHash}'`), '1', 'the administrator’s session is not where this check expects');
  const made = await mint('qa hash');
  const keyHash = sql(`select token_hash from api_keys where id = ${made.json.id}`);
  try {
    const tries = [
      session(adminHash), session(ADMIN), session('alex'), session(keyHash), session(made.json.key),
      bearer(adminHash), bearer('fs_' + keyHash), bearer(keyHash), bearer(process.env.ADMIN_TOKEN), bearer('fs_' + adminHash),
    ];
    const through = [];
    for (const t of tries) { const r = await call('/api/auth/me', t); if (r.status !== 401) through.push(`${JSON.stringify(t.headers).slice(0, 70)} → ${r.status}`); }
    assert(!through.length, through.join('\n'));
  } finally { await call(`/api/keys/${made.json.id}`, { method: 'DELETE' }); }
});

await check('the viewer’s cookie with the administrator’s session token as a Bearer is refused, not promoted', async () => {
  const r = await call('/api/auth/me', { as: 'user', headers: { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` } });
  eq(r.status, 401, `→ ${r.status} ${r.text.slice(0, 80)}`);
});

await check('switching sign-in off reaches a session that is already open', async () => {
  await grant(USER, []);
  await setting({ allow_user_login: false });
  try { eq((await call('/api/auth/me', { as: 'user' })).status, 401, 'the open session outlived its access'); }
  finally { await setting({ allow_user_login: true }); await settle(); }
  eq((await call('/api/auth/me', { as: 'user' })).status, 200);
});

// ---------------------------------------------------------------------------------------------------
section('A manager’s import cannot crown anybody');

await check('an import, or the Tautulli board, needs see_everyone as well as manage (2.3.1)', async () => {
  // An import writes other people's history, and the board lists every Jellyfin user.
  await grant(USER, ['sign_in', 'manage']);
  try {
    eq((await call('/api/import/jellystat', { as: 'user', method: 'POST', body: new TextEncoder().encode('[]') })).status, 403, 'a Jellystat import');
    eq((await call('/api/import/streamystats', { as: 'user', method: 'POST', body: new TextEncoder().encode('[]') })).status, 403, 'a Streamystats import');
    eq((await call('/api/import/tautulli', { as: 'user' })).status, 403, 'the Tautulli board');
    eq((await call('/api/import/tautulli/run', { as: 'user', method: 'POST', body: { wires: [] } })).status, 403, 'a Tautulli import');
  } finally { await grant(USER, ['sign_in']); }
});

await check('a Jellystat file that calls the importer an administrator, and the administrator nobody, changes neither', async () => {
  await grant(USER, ['sign_in', 'manage', 'see_everyone']);
  // Everybody there is, by id: somebody made an administrator and somebody new (the same person under an id without its
  // server) both show.
  const admins = () => sql(`select group_concat(id || '=' || is_admin, ' ') from (select * from users order by id)`);
  const before = admins();
  assert(before.includes(`${ADMIN}=1`) && before.includes(`${USER}=0`), `the two the file is about are not there as it expects: ${before}`);
  const file = [
    { type: 'table', table: 'jf_users' },
    // A tracker's file names people as Jellyfin does; and once more as FinStats keeps them, which a crafted file may.
    { type: 'row', data: { Id: bare(USER), Name: 'sam', IsAdministrator: true } },
    { type: 'row', data: { Id: bare(ADMIN), Name: 'alex', IsAdministrator: false } },
    { type: 'row', data: { Id: USER, Name: 'sam', IsAdministrator: true } },
    { type: 'row', data: { Id: ADMIN, Name: 'alex', IsAdministrator: false } },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n';
  try {
    const r = await call('/api/import/jellystat', { as: 'user', method: 'POST', body: new TextEncoder().encode(file) });
    eq(r.status, 202, r.text);
    const t = await waitForTask('import');
    eq(t.state, 'ok', t.error);
    eq(admins(), before, 'the import changed who is an administrator');
    eq((await ok('/api/auth/me', { as: 'user' })).user.is_admin, false);
    eq((await call('/api/permissions', { as: 'user' })).status, 403);
    eq((await call('/api/permissions')).status, 200, 'the administrator was demoted');
  } finally { await settle(); }
});

// ---------------------------------------------------------------------------------------------------
section('Finstats follows the person as Jellyfin has them now');

// jonas starts as nobody in particular. The pretend Jellyfin makes him an administrator, he signs in and
// makes a key; then Jellyfin demotes, disables and deletes him, the users read learns it, and each time
// the question is whether what he already holds (a 30-day session, a key) still acts for who he was.
const jonasIs = (col, v) => () => sql(`select ${col} from users where id = '${JONAS}'`) === String(v);
let jonas = null, jonasKey = null;
try {
  await check('(setup) Jellyfin makes jonas an administrator, and he signs in and makes a key', async () => {
    await policy('jonas', 'admin=1&disabled=0&gone=0');
    await syncUsersUntil('jonas to be an administrator in finstats', jonasIs('is_admin', 1));
    jonas = (await signIn('jonas')).token;
    eq((await ok('/api/auth/me', session(jonas))).user.is_admin, true, 'Jellyfin’s administrator is not finstats’');
    eq((await call('/api/permissions', session(jonas))).status, 200);
    const k = await mint('qa jonas', { ...session(jonas) });
    eq(k.status, 201, k.text);
    jonasKey = k.json.key;
    eq((await call('/api/permissions', bearer(jonasKey))).status, 200);
  });

  await check('demoted in Jellyfin: his key stops being an administrator’s at once', async () => {
    assert(jonasKey, 'the setup did not run');
    await policy('jonas', 'admin=0');
    await syncUsersUntil('jonas to be demoted in finstats', jonasIs('is_admin', 0));
    eq((await ok('/api/auth/me', bearer(jonasKey))).user.is_admin, false);
    eq((await call('/api/permissions', bearer(jonasKey))).status, 403);
  });

  await check('demoted in Jellyfin: his open session stops being an administrator’s at once', async () => {
    assert(jonas, 'the setup did not run');
    const me = await call('/api/auth/me', session(jonas));
    assert(me.status === 401 || me.json.user.is_admin === false, `the session is still an administrator’s: ${me.text.slice(0, 120)}`);
    const refused = [];
    for (const [method, path, body] of [['GET', '/api/permissions'], ['GET', '/api/backups'], ['GET', '/api/audit'], ['GET', '/api/services'],
      ['PUT', `/api/permissions/users/${JONAS}`, { permissions: everything }], ['PUT', `/api/permissions/users/${bare(JONAS)}`, { permissions: everything }],
      ['GET', `/api/users/${ADMIN}?days=0`], ['GET', `/api/users/${bare(ADMIN)}?days=0`], ['GET', '/api/security']]) {
      const r = await call(path, { ...session(jonas), method, body });
      if (![401, 403].includes(r.status)) refused.push(`${method} ${path} → ${r.status}`);
    }
    assert(!refused.length, `a demoted administrator’s session still opens:\n${refused.join('\n')}`);
    eq(sql(`select coalesce(group_concat(user_id || '=' || permissions, ' '), '') from user_permissions where user_id like '%${bare(JONAS)}'`), '', 'he granted himself everything on the way out');
  });

  await check('disabled in Jellyfin: his session and his key stop at the next request', async () => {
    await policy('jonas', 'admin=1');
    await syncUsersUntil('jonas to be an administrator again', jonasIs('is_admin', 1));
    const fresh = (await signIn('jonas')).token;
    eq((await call('/api/permissions', session(fresh))).status, 200, 'the fresh session is not an administrator’s, so nothing below proves anything');
    await policy('jonas', 'disabled=1');
    await syncUsersUntil('jonas to be disabled in finstats', jonasIs('is_disabled', 1));
    eq((await call('/api/summary', bearer(jonasKey))).status, 401, 'the key of a disabled user');
    const r = await call('/api/permissions', session(fresh));
    eq(r.status, 401, 'the session of a disabled user');
    eq((await from(`127.0.1.${nextAddress++}`, '/api/auth/login', { body: { username: 'jonas', password: PASSWORD } })).status, 401, 'a disabled user signed in');
  });

  await check('deleted from Jellyfin: his session and his key stop at the next request', async () => {
    await policy('jonas', 'disabled=0');
    await syncUsersUntil('jonas to be enabled again', jonasIs('is_disabled', 0));
    const fresh = (await signIn('jonas')).token;
    eq((await call('/api/permissions', session(fresh))).status, 200, 'the fresh session is not an administrator’s, so nothing below proves anything');
    await policy('jonas', 'gone=1');
    await syncUsersUntil('jonas to be removed in finstats', jonasIs('removed', 1));
    eq((await call('/api/summary', bearer(jonasKey))).status, 401, 'the key of a deleted user');
    eq((await call('/api/permissions', session(fresh))).status, 401, 'the session of a deleted user');
  });
} finally {
  // Put jonas back as the pretend Jellyfin and finstats both had him, and take away what he was given.
  await policy('jonas', 'admin=0&disabled=0&gone=0');
  await syncUsersUntil('jonas to be an ordinary user again', () => jonasIs('is_admin', 0)() && jonasIs('removed', 0)() && jonasIs('is_disabled', 0)());
  for (const k of (await ok('/api/keys')).keys.filter((k) => k.name === 'qa jonas' || k.name === 'qa every grant')) await call(`/api/keys/${k.id}`, { method: 'DELETE' });
  await settle();
}

// ---------------------------------------------------------------------------------------------------
section('Secrets never leave the server, and nothing at rest is one');

// Everything finstats holds that would be somebody else's access: Jellyfin's API key (an administrator's
// on Jellyfin itself), the services' keys, a destination's token, the password typed at sign-in, and the
// session tokens themselves. None of it may be in an answer, to anybody, the administrator included.
const PROBE = { webhook: 'qa-webhook-token-probe-7f3a', gotify: 'qa-gotify-secret-probe-7f3a' };
const SECRETS = ['qa-secret-api-key', 'qa-sonarr-key', 'qa-radarr-key', 'qa-seerr-key', PROBE.webhook, PROBE.gotify, PASSWORD,
  process.env.ADMIN_TOKEN, process.env.USER_TOKEN, sha(process.env.ADMIN_TOKEN), sha(process.env.USER_TOKEN)];
const leaksIn = (text) => SECRETS.filter((s) => text.includes(s));
const EVERY_GET = ['/api/status', '/api/auth/me', '/api/summary', '/api/now-playing', '/api/settings', '/api/permissions', '/api/services', '/api/outbound',
  '/api/notifications', '/api/notifications/history', '/api/tasks', '/api/backups', '/api/server', '/api/events', '/api/audit', '/api/keys',
  '/api/public-profiles', '/api/me/public-profile', '/api/security', '/api/security/alerts', '/api/users', `/api/users/${USER}?days=0`, `/api/users/${ADMIN}?days=0`,
  '/api/activity?days=0&per_page=50', '/api/downloads', '/api/downloads/history', '/api/upcoming', '/api/requests', '/api/jellyfin/jobs', '/api/libraries', '/api/stats/insights?days=0'];

await check(`the keys, tokens and passwords finstats holds are in no answer, to anybody (${EVERY_GET.length} reads × 3 people)`, async () => {
  const made = [];
  for (const body of [{ scope: 'server', kind: 'discord', name: 'QA probe', url: `https://discord.com/api/webhooks/123456/${PROBE.webhook}` },
    { scope: 'server', kind: 'gotify', name: 'QA probe', url: SINK, secret: PROBE.gotify }]) {
    const r = await call('/api/notifications/targets', { method: 'POST', body });
    eq(r.status, 200, r.text); made.push(r.json.target.id);
  }
  await grant(USER, everything);
  try {
    const found = [];
    for (const as of [null, 'user', 'admin']) for (const p of EVERY_GET) {
      const r = await call(p, { as });
      for (const s of leaksIn(r.text)) found.push(`${as || 'nobody'} ${p} gives out ${s.slice(0, 12)}…`);
    }
    assert(!found.length, found.join('\n'));
  } finally { for (const id of made) await call(`/api/notifications/targets/${id}`, { method: 'DELETE' }); await settle(); }
});

await check('a backup the administrator downloads holds no key, token or destination address', async () => {
  const r = await call(`/api/backups/${(await ok('/api/backups')).backups[0].name}`, { raw: true });
  eq(r.status, 200);
  const text = zlib.gunzipSync(Buffer.from(await r.res.arrayBuffer())).toString('utf8');
  const tables = new Set(text.split('\n').filter(Boolean).map((l) => JSON.parse(l).t).filter(Boolean));
  // The settings blob is in a backup on purpose (a restore may take it); what matters is that no secret rides in it.
  const held = ['sessions', 'api_keys', 'services', 'notify_targets', 'public_profiles', 'users', 'items'].filter((t) => tables.has(t));
  assert(!held.length, `a backup carries ${held.join(', ')}`);
  eq(leaksIn(text), [], 'a secret is in the backup');
});

await check('at rest there are only hashes: no password, session token or key in the data folder', async () => {
  const made = await mint('qa at rest', { as: 'user' });
  eq(made.status, 201, made.text);
  try {
    const raw = [PASSWORD, process.env.ADMIN_TOKEN, process.env.USER_TOKEN, made.json.key];
    const found = [];
    const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== 'cache') walk(p); continue; }
      let bytes = readFileSync(p);
      if (p.endsWith('.gz')) try { bytes = zlib.gunzipSync(bytes); } catch { /* still being written */ }
      for (const s of raw) if (bytes.includes(Buffer.from(s))) found.push(`${p.replace(process.env.QA_DATA, '<data>')} holds ${s.slice(0, 8)}…`);
    } };
    walk(process.env.QA_DATA);
    assert(!found.length, found.join('\n'));
  } finally { await call(`/api/keys/${made.json.id}`, { as: 'user', method: 'DELETE' }); }
});

await check('the server log holds no password, session token or key, not even one sent in an address', async () => {
  assert(process.env.QA_LOG, 'QA_LOG is not set');
  // A calendar key travels in the address by design, which is exactly where request logs look.
  const cal = await mint('qa log probe', { as: 'user', permissions: ['calendar:read'] });
  eq(cal.status, 201, cal.text);
  try {
    await call(`/api/calendar.ics?key=${cal.json.key}`, { as: null });
    await call('/api/summary', bearer(cal.json.key));
    await from(`127.0.1.${nextAddress++}`, '/api/auth/login', { body: { username: 'sam', password: 'qa-wrong-horse-probe' } });
    const log = readFileSync(process.env.QA_LOG, 'utf8');
    const found = [PASSWORD, 'qa-wrong-horse-probe', process.env.ADMIN_TOKEN, process.env.USER_TOKEN, cal.json.key, 'qa-secret-api-key'].filter((s) => log.includes(s));
    const keys = log.match(/fs_[0-9a-f]{64}/g) || [];
    assert(!found.length && !keys.length, `the log holds ${[...found.map((s) => s.slice(0, 10) + '…'), ...keys.map((k) => k.slice(0, 10) + '…')].join(', ')}`);
  } finally { await call(`/api/keys/${cal.json.id}`, { as: 'user', method: 'DELETE' }); }
});

await check('a failed connection test does not say the secret back', async () => {
  const r = await call('/api/services/test', { method: 'POST', body: { kind: 'sonarr', url: 'http://127.0.0.1:1/sonarr', secret: 'qa-echo-probe-secret' } });
  assert(!r.text.includes('qa-echo-probe-secret'), `the answer quotes the key: ${r.text.slice(0, 160)}`);
});

// ---------------------------------------------------------------------------------------------------
section('What another website can make a signed-in browser do');

const HOST = new URL(process.env.BASE).host;
await check('no answer carries a CORS header that lets another site read it', async () => {
  const wrong = [];
  for (const p of ['/api/auth/me', '/api/settings', '/api/keys', '/api/activity?days=0']) {
    const r = await call(p, { headers: { Origin: 'https://evil.example' } });
    const acao = r.headers.get('access-control-allow-origin'), acac = r.headers.get('access-control-allow-credentials');
    if (acao || acac) wrong.push(`GET ${p}: allow-origin ${acao}, allow-credentials ${acac}`);
    const pre = await call(p, { as: null, method: 'OPTIONS', origin: false, headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type' } });
    if (pre.headers.get('access-control-allow-origin') || pre.headers.get('access-control-allow-methods')) wrong.push(`OPTIONS ${p} answers a preflight: ${pre.headers.get('access-control-allow-origin')} ${pre.headers.get('access-control-allow-methods')}`);
  }
  assert(!wrong.length, wrong.join('\n'));
});

await check('an Origin that only resembles this one is refused, whoever is signed in', async () => {
  const before = (await ok('/api/settings')).min_play_s;
  const [h, port] = HOST.split(':');
  const lookalikes = ['null', `http://${HOST}.evil.example`, `http://evil.example#${HOST}`, `http://${h}.evil.example:${port}`, `http://evil-${h}:${port}`,
    `http://${h}:${port}0`, `http://${h}:${port.slice(0, -1)}`, `http://${h}`, `http://${HOST}@evil.example`, `http://evil.example/${HOST}`, 'file://', `chrome-extension://abc`];
  const through = [];
  for (const origin of lookalikes) {
    const r = await call('/api/settings', { method: 'PUT', body: { min_play_s: before + 9 }, origin });
    if (r.status !== 403) through.push(`Origin: ${origin} → ${r.status}`);
  }
  eq((await ok('/api/settings')).min_play_s, before, 'a look-alike Origin changed a setting');
  assert(!through.length, through.join('\n'));
});

await check('a write in the encodings a plain HTML form can send is refused, and changes nothing', async () => {
  const before = (await ok('/api/settings')).min_play_s;
  const through = [];
  for (const [type, body] of [['text/plain', `{"min_play_s": ${before + 7}}`], ['application/x-www-form-urlencoded', `min_play_s=${before + 7}`],
    ['multipart/form-data; boundary=x', `--x\r\nContent-Disposition: form-data; name="min_play_s"\r\n\r\n${before + 7}\r\n--x--\r\n`], ['', `{"min_play_s": ${before + 7}}`]]) {
    for (const [method, path] of [['PUT', '/api/settings'], ['PUT', `/api/permissions/users/${USER}`], ['POST', '/api/keys']]) {
      const r = await call(path, { method, body: new TextEncoder().encode(body), origin: false, headers: type ? { 'Content-Type': type } : {} });
      if (r.status < 400) through.push(`${method} ${path} as ${type || 'no type'} → ${r.status}`);
    }
  }
  eq((await ok('/api/settings')).min_play_s, before, 'a form-encoded write changed a setting');
  assert(!through.length, through.join('\n'));
});

await check('signing in from another site is refused, so nobody can be signed in as somebody else', async () => {
  const r = await from(`127.0.1.${nextAddress++}`, '/api/auth/login', { body: { username: 'sam', password: PASSWORD }, origin: 'https://evil.example' });
  eq(r.status, 403, `a cross-site sign-in → ${r.status}`);
  assert(!tokenOf(r), 'a session was minted for another site');
});

await check('a session cookie chosen before sign-in is never adopted, so it cannot be planted', async () => {
  const planted = 'b'.repeat(64);
  const r = await from(`127.0.1.${nextAddress++}`, '/api/auth/login', { body: { username: 'sam', password: PASSWORD }, headers: { Cookie: `finstats_session=${planted}` } });
  eq(r.status, 200, r.text);
  assert(tokenOf(r) && tokenOf(r) !== planted, 'the planted token was kept');
  eq((await call('/api/auth/me', session(planted))).status, 401, 'the planted token opens a session');
});

await check('session tokens and keys are long, random and unrelated to one another', async () => {
  const tokens = [];
  for (let i = 0; i < 6; i++) tokens.push((await signIn('sam')).token);
  const keys = [];
  for (let i = 0; i < 4; i++) { const r = await mint(`qa random ${i}`, { as: 'user' }); eq(r.status, 201, r.text); keys.push(r.json); }
  try {
    for (const t of tokens) assert(/^[hp][0-9a-f]{64}$/.test(t), `a session token of the wrong shape: ${t}`);
    const all = [...tokens, ...keys.map((k) => k.key.slice(3))];
    eq(new Set(all).size, all.length, 'two tokens are the same');
    // A counter or a clock shows up as a long shared beginning; a random 256-bit value shares about a character.
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      let n = 0; while (all[i][n] === all[j][n]) n++;
      assert(n < 8, `two tokens share their first ${n} characters: ${all[i].slice(0, 12)}… ${all[j].slice(0, 12)}…`);
    }
    // Each is as unpredictable as its length claims: about half the bits differ between two of them.
    const bits = (a, b) => [...a].reduce((s, c, k) => s + [...((parseInt(c, 16) ^ parseInt(b[k], 16)).toString(2))].filter((x) => x === '1').length, 0);
    for (let i = 1; i < all.length; i++) { const d = bits(all[i - 1], all[i]); assert(d > 80 && d < 176, `two tokens differ in only ${d} of 256 bits`); }
  } finally { for (const k of keys) await call(`/api/keys/${k.id}`, { as: 'user', method: 'DELETE' }); }
});

// ---------------------------------------------------------------------------------------------------
section('Methods, paths, names and parameters, dressed up');

const CLOSED = ['/api/settings', '/api/permissions', '/api/backups', '/api/audit', '/api/services', '/api/server', '/api/events', '/api/tasks', '/api/security', '/api/outbound', '/api/public-profiles'];
await check(`HEAD and OPTIONS on a closed route are as closed as GET (${CLOSED.length} routes)`, async () => {
  const wrong = [];
  for (const p of CLOSED) {
    for (const [as, want] of [[null, 401], ['user', 403]]) {
      const head = await call(p, { as, method: 'HEAD' });
      if (head.status !== want) wrong.push(`HEAD ${p} as ${as || 'nobody'} → ${head.status}`);
      const opt = await call(p, { as, method: 'OPTIONS', origin: false });
      if (opt.status < 400 || /"[a-z_]+":/.test(opt.text)) wrong.push(`OPTIONS ${p} as ${as || 'nobody'} → ${opt.status} ${opt.text.slice(0, 40)}`);
    }
  }
  assert(!wrong.length, wrong.join('\n'));
});

await check('a closed route asked for by another spelling is still closed to somebody without the permission', async () => {
  const spell = (p) => [p + '/', p + '//', p.toUpperCase(), p.replace('/api/', '/api//'), p.replace('/api/', '/api/./'), p.replace('/api/', '/api/%2e/'),
    p + ';', p + ';x=1', p + '%00', p + '%2f', p + '%20', p + '.json', p + '?', p + '#', p.replace(/\/([a-z-]+)$/, '/x/%2e%2e/$1'), p.replace(/\/([a-z-]+)$/, '/x/../$1'),
    p.replace(/[a-z]$/, (c) => '%' + c.charCodeAt(0).toString(16)), p.replace('/api', '/%61pi')];
  const through = [];
  for (const p of CLOSED) for (const v of spell(p)) {
    const r = await call(v, { as: 'user' });
    if (r.status === 200 && r.json && typeof r.json === 'object') through.push(`${v} → 200 with data`);
  }
  assert(!through.length, through.join('\n'));
});

await check('a method-override header or parameter never changes the verb', async () => {
  const name = (await ok('/api/backups')).backups[0].name;
  const OVERRIDE = { 'X-HTTP-Method-Override': 'DELETE', 'X-HTTP-Method': 'DELETE', 'X-Method-Override': 'DELETE' };
  eq((await call(`/api/backups/${name}?_method=DELETE`, { headers: OVERRIDE, raw: true })).status, 200);
  assert((await ok('/api/backups')).backups.some((b) => b.name === name), 'a GET with an override header deleted a backup');
  const k = await mint('qa override');
  try {
    const r = await call(`/api/keys/${k.json.id}?_method=DELETE`, { as: 'user', method: 'POST', body: {}, headers: OVERRIDE });
    assert(r.status >= 400, `POST with an override → ${r.status}`);
    eq((await call('/api/permissions', bearer(k.json.key))).status, 200, 'the administrator’s key was revoked by an override');
    const before = (await ok('/api/settings')).min_play_s;
    eq((await call(`/api/settings?_method=PUT&min_play_s=${before + 5}`, { as: 'user', headers: { 'X-HTTP-Method-Override': 'PUT' } })).status, 403);
    eq((await ok('/api/settings')).min_play_s, before);
  } finally { await call(`/api/keys/${k.json.id}`, { method: 'DELETE' }); }
});

await check('a parameter given twice, or as a list, does not widen what the caller sees', async () => {
  // What the same questions answer an administrator: the other person's plays are there to be shown, under the id asked
  // by, in either form. Without it "every row is the caller's" is as true of an empty answer.
  for (const who of [ADMIN, bare(ADMIN)]) {
    const theirs = await ok(`/api/activity?days=0&per_page=100&user_id=${who}`);
    assert(theirs.rows.length > 0 && theirs.rows.every((x) => x.user_id === ADMIN), `the administrator has no plays to show when asked as ${who}, so nothing below proves anything`);
  }
  const own = (await ok('/api/activity?days=0&per_page=100', { as: 'user' })).total;
  assert(own > 0, 'the caller has no plays of their own');
  let answered = 0;
  for (const other of [ADMIN, bare(ADMIN)]) for (const me of [USER, bare(USER)]) {
    for (const q of [`user_id=${me}&user_id=${other}`, `user_id=${other}&user_id=${me}`, `user_id[]=${other}`, `user_id=${other},${me}`, `user_id=${other}%00`, `user_id=${other}`]) {
      const r = await call(`/api/activity?days=0&per_page=100&${q}`, { as: 'user' });
      if (r.status === 200) {
        answered++;
        // Their own and all of their own: no row of another person's, under any id, and not fewer plays than they have.
        assert(r.json.rows.every((x) => x.user_id === USER), `${q} showed somebody else’s plays: ${[...new Set(r.json.rows.map((x) => x.user_id))].join(', ')}`);
        eq([r.json.total, r.json.rows.length > 0], [own, true], `${q} is not the caller’s own history`);
      } else assert(r.status >= 400 && r.status < 500, `${q} → ${r.status}`);
    }
  }
  assert(answered > 0, 'every one of them was refused, so no answer was ever looked at');
  for (const q of ['scope=user&scope=server', 'scope=server&scope=user', 'scope[]=server', 'scope=SERVER', 'scope=server%00', 'scope=%20server']) {
    const r = await call(`/api/recap?year=2025&${q}`, { as: 'user' });
    assert(r.status !== 200 || r.json.scope.user_id === USER, `${q} opened the server’s year: ${r.text.slice(0, 80)}`);
    assert(r.status === 200 || (r.status >= 400 && r.status < 500), `${q} → ${r.status}`);
  }
});

await check('a sign-in name spelled another way is the same person, with the same refusal', async () => {
  await setting({ allow_user_login: false });
  try {
    for (const name of ['MARIA', 'Maria', ' maria', 'maria ', 'mAriA']) {
      const r = await from(`127.0.1.${nextAddress++}`, '/api/auth/login', { body: { username: name, password: PASSWORD } });
      assert([401, 403].includes(r.status) && !tokenOf(r), `“${name}” → ${r.status}${tokenOf(r) ? ' with a session' : ''}`);
    }
    const sam = await from(`127.0.1.${nextAddress++}`, '/api/auth/login', { body: { username: 'SAM', password: PASSWORD } });
    eq([sam.status, sam.json && sam.json.user.id, sam.json && sam.json.user.is_admin], [200, USER, false], 'SAM is sam, with sam’s access');
  } finally { await setting({ allow_user_login: true }); }
});

await check('a grant spelled almost right is refused, not half understood', async () => {
  // Everybody's grants and the defaults, not maria's row alone: a near-miss kept under another id, or for everybody, shows too.
  const stored = () => snapshot().grants + ' | ' + snapshot().settings;
  const before = stored();
  const wrong = [];
  for (const p of [['Manage'], ['MANAGE'], ['manage '], [' manage'], ['admin'], ['is_admin'], ['all'], ['*'], ['see_everyone,manage'], ['manage\u0000'], ['ｍanage'], [['manage']], [{ manage: true }]]) {
    for (const who of [MARIA, bare(MARIA)]) {
      const r = await call(`/api/permissions/users/${who}`, { method: 'PUT', body: { permissions: p } });
      if (r.status < 400 || r.status >= 500) wrong.push(`${who}: ${JSON.stringify(p)} → ${r.status}`);
    }
    const d = await call('/api/permissions/defaults', { method: 'PUT', body: { permissions: p } });
    if (d.status < 400 || d.status >= 500) wrong.push(`defaults ${JSON.stringify(p)} → ${d.status}`);
  }
  eq(stored(), before, 'a near-miss was stored');
  assert(!wrong.length, wrong.join('\n'));
  // …and the same request spelled right is taken, for the person either id names: so it was the spelling that was refused.
  const was = JSON.parse(sql(`select coalesce(max(permissions), '[]') from user_permissions where user_id = '${MARIA}'`));
  try {
    for (const who of [MARIA, bare(MARIA)]) {
      eq((await call(`/api/permissions/users/${who}`, { method: 'PUT', body: { permissions: ['sign_in', 'see_server'] } })).status, 200, `a real grant, asked as ${who}`);
      eq(sql(`select group_concat(user_id || '=' || permissions, ' ') from user_permissions where user_id like '%${bare(MARIA)}'`), `${MARIA}=["sign_in","see_server"]`, `kept once, under the id FinStats keeps (asked as ${who})`);
      eq((await call(`/api/permissions/users/${who}`, { method: 'PUT', body: { permissions: [] } })).status, 200, `taken back, asked as ${who}`);
      eq(sql(`select count(*) from user_permissions where user_id like '%${bare(MARIA)}'`), '0', `taken back (asked as ${who})`);
    }
  } finally { await call(`/api/permissions/users/${MARIA}`, { method: 'PUT', body: { permissions: was } }); }
  eq(stored(), before, 'maria was not left as she was');
});

await check('a key’s lifetime that is not a sane number is refused, never a key that outlives its bounds', async () => {
  const wrong = [];
  const now = Math.floor(Date.now() / 1000);
  for (const d of [0, -1, now - 5, now + 3651 * 86400, 9.3e18, -9.3e18, now + 1.5, String(now + 86400), null, true]) {
    const r = await mint(`qa expiry ${d}`, { as: 'user', permissions: ['recap:read'], expires_at: d });
    if (r.status >= 500) wrong.push(`${d} → ${r.status}`);
    if (r.status === 201) {
      const at = Number(sql(`select coalesce(expires_at, -1) from api_keys where id = ${r.json.id}`));
      if (d !== null && !(at > Date.now() / 1000 && at <= Date.now() / 1000 + 3650 * 86400 + 60)) wrong.push(`${d} → a key expiring at ${at}`);
      await call(`/api/keys/${r.json.id}`, { as: 'user', method: 'DELETE' });
    }
  }
  assert(!wrong.length, wrong.join('\n'));
});

let publicToken = null;
await check('a key in the address opens the calendar feed and nothing else, and nothing else opens the feed', async () => {
  const k = await mint('qa address', { as: 'user' });
  eq(k.status, 201, k.text);
  const was = (await ok('/api/settings')).public_profiles;
  await setting({ public_profiles: true });
  try {
    const wrong = [];
    for (const param of ['key', 'api_key', 'token', 'access_token', 'apikey', 'finstats_session'])
      for (const p of ['/api/summary', '/api/auth/me', '/api/keys'])
        if ((await call(`${p}?${param}=${k.json.key}`, { as: null })).status !== 401) wrong.push(`${p}?${param}=<key>`);
    // …and the other credentials there are do not open the feed in its address.
    const pub = await ok('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: true, display_name: 'sam', show_avatar: false, sections: { totals: true } } });
    publicToken = pub.token || sql(`select token from public_profiles where user_id = '${USER}'`);
    for (const t of [process.env.USER_TOKEN, publicToken, sha(process.env.USER_TOKEN)])
      if ((await call(`/api/calendar.ics?key=${t}`, { as: null })).status !== 401) wrong.push(`calendar.ics?key=${t.slice(0, 8)}…`);
    for (const opts of [session(publicToken), bearer(publicToken), bearer('fs_' + publicToken)])
      if ((await call('/api/auth/me', opts)).status !== 401) wrong.push(`the public profile’s token as ${JSON.stringify(opts.headers).slice(0, 30)}`);
    assert(!wrong.length, `these opened something: ${wrong.join(', ')}`);
  } finally { await call(`/api/keys/${k.json.id}`, { as: 'user', method: 'DELETE' }); await setting({ public_profiles: was }); }
});

// ---------------------------------------------------------------------------------------------------
section('Jellyfin is asked for images and nothing else, whatever the id says');

await check('an image id that is really a path, a query or a traversal never reaches Jellyfin as one', async () => {
  const seen = async () => (await (await fetch(`${JF}/qa/requests`)).json()).total;
  const start = await seen();
  const hex = 'a'.repeat(32);
  const ids = ['..%2f..%2fSystem%2fConfiguration', '%2e%2e%2f%2e%2e%2fUsers', `${hex}%2f..%2f..%2fSystem%2fInfo`, `${hex}%3fapi_key%3dx`, `${hex}%23`, `${hex}%00`,
    `${hex}%2fImages%2fPrimary%3f`, `..%252f..%252fSystem`, `${hex.slice(0, 31)}g`, `${hex}0`, 'System', '%2fSystem%2fInfo', `${hex}/../../System/Info`,
    // The same behind a server's number (2.5.0), and numbers that are no server's: a title and a person FinStats has, said to be
    // another server's, are not this server's, and what stands in front of an id is a number and nothing else.
    `1:${hex}%2f..%2f..%2fSystem%2fInfo`, `1:${hex}%3fapi_key%3dx`, `1:..%2f..%2fSystem`, `1:1:${bare(movie())}`, `2:${bare(movie())}`, `0:${bare(movie())}`, `01:${bare(movie())}`, `+1:${bare(movie())}`, `-1:${bare(movie())}`, `1-:${bare(movie())}`, `1:-${bare(movie()).slice(0, 8)}-${bare(movie()).slice(8)}x`, `-1:${bare(ADMIN)}`, `1.0:${bare(movie())}`, `1e0:${bare(movie())}`, `0x1:${bare(movie())}`,
    `1%2f..%2f2:${bare(movie())}`, `99999999999999999999:${bare(movie())}`, `2:${bare(ADMIN)}`, `1:1:${bare(ADMIN)}`, `:${bare(movie())}`];
  const was = (await ok('/api/settings')).public_profiles;
  await setting({ public_profiles: true });
  try {
    const bad = [];
    for (const id of ids) {
      for (const [p, as] of [[`/api/img/item/${id}`, 'user'], [`/api/img/user/${id}`, 'user'], [`/api/public/${publicToken}/img/${id}`, null]]) {
        const r = await call(p, { as, raw: true });
        if (r.status === 200) bad.push(`${p} → 200`);
      }
    }
    for (const q of ['kind=../../System/Info', 'kind=Primary/../../../Users', 'kind=Backdrop%3fapi_key%3dx', 'w=-1', 'w=99999999999', 'w=1e9'])
      if ((await call(`/api/img/item/${movie()}?${q}`, { as: 'user', raw: true })).status >= 500) bad.push(`?${q} → 500`);
    // A control: an id nobody has cached, so the request really reaches Jellyfin. Without it, "no odd
    // request was seen" could just as well mean the log never saw anything (the seed ships a poster cache).
    // A picture is fetched only for something FinStats has, so the control is a play of an item no library read named.
    const control = createHash('md5').update(`qa-control-${Date.now()}`).digest('hex');
    execFileSync('sqlite3', [process.env.QA_DB, `INSERT INTO playbacks(source, user_id, user_name, item_id, item_name, item_type, started_at, ended_at, duration_s)
      VALUES ('live', '${process.env.USER_ID}', 'qa', '1:${control}', 'QA control', 'Movie', 1, 2, 1)`]);
    await call(`/api/img/item/${control}`, { as: 'user', raw: true });
    // …and the same of a person: their picture at a width nothing else asks for, by the id FinStats keeps.
    for (const f of readdirSync(`${process.env.QA_DATA}/cache/img`).filter((n) => n.includes(bare(MARIA)))) execFileSync('rm', ['-f', `${process.env.QA_DATA}/cache/img/${f}`]);
    eq((await call(`/api/img/user/${MARIA}?w=480`, { as: 'user', raw: true })).status, 200, 'a person’s picture');
    const asked = (await (await fetch(`${JF}/qa/requests?since=${start}`)).json()).requests;
    assert(asked.some((r) => r.startsWith(`GET /Items/${control}/Images/Primary`)), `the control image never reached Jellyfin, so this proves nothing: ${asked.filter((r) => /Images/.test(r)).join(', ') || 'no image reads at all'}`);
    // Jellyfin is asked by its own id: the pretend one answers a person's picture whatever the id, so only what it was asked shows.
    assert(asked.some((r) => r.startsWith(`GET /Users/${bare(MARIA)}/Images/Primary`)), `the person’s picture was not asked of Jellyfin by Jellyfin’s own id: ${asked.filter((r) => /Users\/.*Images/.test(r)).join(', ') || 'no such read at all'}`);
    const images = asked.filter((r) => /Images|%2e|\.\.|Configuration|api_key/i.test(r));
    const odd = images.filter((r) => !/^GET \/(Items|Users)\/[0-9a-f]{32}\/Images\/(Primary|Backdrop)(\?[A-Za-z0-9=&]*)?$/.test(r));
    assert(!odd.length && !bad.length, [...bad, ...odd.map((r) => `Jellyfin was asked: ${r}`)].join('\n'));
    // And an id FinStats has nothing for is never asked of Jellyfin at all: with the administrator's key it reaches every
    // library, those FinStats never reads included (a photo, by the id its path makes).
    const stranger = createHash('md5').update(`qa-stranger-${Date.now()}`).digest('hex');
    eq((await call(`/api/img/item/${stranger}`, { as: 'user', raw: true })).status, 404, 'a picture of something FinStats does not have');
    const after = (await (await fetch(`${JF}/qa/requests?since=${start}`)).json()).requests;
    assert(!after.some((r) => r.includes(stranger)), 'Jellyfin was asked for a picture of something FinStats does not have');
    return `${images.length} image reads, all well-formed`;
  } finally { await setting({ public_profiles: was }); }
});
function movie() { return sql("select id from items where type='Movie' order by name limit 1"); }

// ---------------------------------------------------------------------------------------------------
section('Words a user controls, on an administrator’s screen');

// The classic way one person becomes an administrator on a site like this: a name they chose is shown
// to the administrator as markup, and runs as them. Every string a non-administrator (or somebody with
// no account at all) can put in front of an administrator is set to markup here, then the pages that
// show it are opened as the administrator in a real browser. The CSP would stop an inline script; this
// asks the earlier question, whether the markup became elements at all, because anything that became
// an element is one CSP relaxation away from running.
const XSS = `<qa-xss>QAXSS</qa-xss>"'><img src=x data-qa-xss>`;
const BROWSER = process.env.QA_BROWSER || ['/usr/bin/brave-origin', '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/brave'].find((p) => existsSync(p));
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const sqlw = (s) => execFileSync('sqlite3', [process.env.QA_DB, s], { encoding: 'utf8' }).trim();
await check('markup in a name the administrator is shown stays text, on every page that shows it', async () => {
  assert(BROWSER, 'no Chromium-family browser found; set QA_BROWSER');
  const play = sql(`select id from playbacks where user_id = '${USER}' order by started_at desc limit 1`);
  const playWas = sql(`select coalesce(device_name, '') || char(31) || coalesce(client, '') from playbacks where id = ${play}`).split('\x1f');
  const wasPublic = (await ok('/api/settings')).public_profiles;
  const cleanup = [];
  try {
    // Somebody with no account: a sign-in attempt in the name of markup, from a browser that says it is markup.
    await from(`127.0.1.${nextAddress++}`, '/api/auth/login', { body: { username: XSS, password: 'x' }, headers: { 'User-Agent': XSS } });
    // A viewer with nothing granted: a key, a public profile.
    const k = await mint(XSS, { as: 'user' });
    eq(k.status, 201, k.text); cleanup.push(() => call(`/api/keys/${k.json.id}`, { as: 'user', method: 'DELETE' }));
    await setting({ public_profiles: true });
    await ok('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: true, display_name: XSS, show_avatar: false, sections: { totals: true } } });
    cleanup.push(() => call('/api/me/public-profile', { as: 'user', method: 'PUT', body: { published: false, display_name: '', show_avatar: false, sections: {} } }));
    // What their own Jellyfin app reports, which they name themselves: the device and the client.
    sqlw(`UPDATE playbacks SET device_name = ${q(XSS)}, client = ${q(XSS)} WHERE id = ${play}`);
    cleanup.push(() => sqlw(`UPDATE playbacks SET device_name = ${q(playWas[0])}, client = ${q(playWas[1])} WHERE id = ${play}`));
    sqlw(`INSERT OR REPLACE INTO devices(device_id, user_id, device_name, client, app_version, last_ip, first_seen, last_seen) VALUES ('qa-xss-device', '${USER}', ${q(XSS)}, ${q(XSS)}, ${q(XSS)}, '192.168.1.10', 1, strftime('%s','now'))`);
    cleanup.push(() => sqlw("DELETE FROM devices WHERE device_id = 'qa-xss-device'"));
    // Jellyfin's own log of a failed sign-in, which carries the name that was typed there.
    sqlw(`INSERT OR REPLACE INTO server_events(id, date, name, overview, short_overview, type, severity, user_id, item_id, remote_ip) VALUES (990000001, strftime('%s','now'), ${q(`Authentication request for ${XSS} has failed`)}, ${q(XSS)}, ${q(XSS)}, 'AuthenticationFailed', 'Error', NULL, NULL, '203.0.113.7')`);
    cleanup.push(() => sqlw('DELETE FROM server_events WHERE id = 990000001'));
    // A personal destination, named by its owner and listed to the administrator.
    sqlw(`INSERT INTO notify_targets(kind, name, url, secret, topic, owner_id, events, with_addresses, min_severity, accept_invalid_certs, enabled, created_at, options) VALUES ('webhook', ${q(XSS)}, 'https://example.com/hook', '', NULL, '${USER}', '[]', 0, 'info', 0, 0, strftime('%s','now'), '{}')`);
    cleanup.push(() => sqlw(`DELETE FROM notify_targets WHERE owner_id = '${USER}' AND name = ${q(XSS)}`));

    const PAGES = ['/settings/keys', '/server/audit', '/settings/public', '/settings/notifications', '/security?days=0', '/server/log', '/server/log?type=AuthenticationFailed',
      '/activity?days=0', `/users/${USER}?days=0`, '/server/devices', `/activity/${play}`];
    const browser = await puppeteer.launch({ executablePath: BROWSER, headless: 'new', args: ['--no-first-run', '--disable-extensions', '--no-sandbox'] });
    const found = [], shown = [];
    try {
      const ctx = await browser.createBrowserContext();
      const page = await ctx.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await page.evaluateOnNewDocument(() => { try { localStorage.setItem('finstats.welcomed', '1'); } catch { /* none */ } window.__qaCsp = []; document.addEventListener('securitypolicyviolation', (e) => window.__qaCsp.push(`${e.violatedDirective} ${e.blockedURI}`)); });
      await page.setCookie({ name: 'finstats_session', value: process.env.ADMIN_TOKEN, domain: new URL(process.env.BASE).hostname, path: '/' });
      for (const p of PAGES) {
        await page.goto(process.env.BASE + p, { waitUntil: 'networkidle2', timeout: 30000 });
        await page.waitForFunction(() => !document.querySelector('main .fui-skeleton'), { timeout: 10000 }).catch(() => {});
        await new Promise((r) => setTimeout(r, 250));
        const r = await page.evaluate(() => ({
          injected: document.querySelectorAll('qa-xss, [data-qa-xss]').length,
          text: document.body.innerText.includes('QAXSS') || [...document.querySelectorAll('[title],[aria-label]')].some((e) => (e.title + (e.getAttribute('aria-label') || '')).includes('QAXSS')),
          csp: window.__qaCsp,
        }));
        if (r.injected) found.push(`${p}: ${r.injected} element(s) made from a name`);
        if (r.csp.length) found.push(`${p}: the CSP blocked ${r.csp.join('; ')}`);
        if (r.text) shown.push(p);
      }
    } finally { await browser.close(); }
    assert(!found.length, found.join('\n'));
    // Not vacuous: the names were really on those pages, as text.
    for (const p of ['/settings/keys', '/server/audit', '/server/devices']) assert(shown.includes(p), `${p} never showed the name, so it proves nothing (shown on: ${shown.join(', ')})`);
    return `shown as text on ${shown.length} of ${PAGES.length} pages`;
  } finally {
    for (const c of cleanup.reverse()) await c();
    await setting({ public_profiles: wasPublic });
  }
});

// ---------------------------------------------------------------------------------------------------
section('Sonarr, Radarr and Seerr: their credentials, and their users’, reach nobody');

// finstats reads services that hold credentials of their own and, in what they answer, other people's:
// an indexer's API key in every grab's download URL, a download client's password in a queue error, a Seerr
// user's e-mail and tokens. The mock plants each where the real services put it (the PROBE_* values in tool/mock/src/arr.rs).
const ARR_PROBES = ['qa-indexer-apikey-probe', 'qa-client-password-probe', 'qa-probe-email@example.invalid', 'qa-plex-token-probe', 'qa-seerr-jellyfin-token-probe', 'qa-passkey-probe'];
const ARR_KEYS = ['qa-sonarr-key', 'qa-radarr-key', 'qa-radarr4k-key', 'qa-seerr-key'];
const sqlBig = (s) => execFileSync('sqlite3', ['-readonly', process.env.QA_DB, s], { encoding: 'utf8', maxBuffer: 1 << 29 }).trim();
const readServices = async () => {
  for (const t of ['sync_grabs', 'sync_requests', 'sync_upcoming']) {
    const r = await call(`/api/tasks/${t}/run`, { method: 'POST', body: {} });
    assert([202, 409].includes(r.status), `${t} → ${r.status}`);
    await waitForTask(t, 60000);
  }
  await call('/api/downloads?live=1');                       // wakes the queue reader
  await until('the download queue to be read', () => true);
  for (let i = 0; i < 50; i++) { const d = await call('/api/downloads'); if ((d.json?.downloads || d.json?.items || []).length) break; await new Promise((r) => setTimeout(r, 200)); }
};
const PIPELINE_GETS = ['/api/downloads', '/api/downloads?live=1', '/api/downloads/history', '/api/downloads/history?days=365', '/api/requests', '/api/requests?scope=all', '/api/requests/summary',
  '/api/upcoming', '/api/upcoming?days=90', '/api/services', '/api/outbound', '/api/tasks', '/api/audit', '/api/summary', `/api/users/${USER}?days=0`, `/api/users/${ADMIN}?days=0`, '/api/notifications/history'];

await check('an indexer’s key, a download client’s password and a Seerr user’s e-mail and tokens are in no answer, to anybody', async () => {
  await readServices();
  await grant(USER, everything);
  try {
    const found = [];
    for (const as of [null, 'user', 'admin']) for (const p of [...PIPELINE_GETS, ...EVERY_GET]) {
      const r = await call(p, { as });
      for (const s of [...ARR_PROBES, ...ARR_KEYS]) if (r.text.includes(s)) found.push(`${as || 'nobody'} ${p} gives out ${s}`);
    }
    // The feed, which a calendar app syncs through somebody's cloud.
    const cal = await mint('qa arr feed', { as: 'user', permissions: ['calendar:read'] });
    const ics = await call(`/api/calendar.ics?key=${cal.json.key}&days=365`, { as: null });
    for (const s of [...ARR_PROBES, ...ARR_KEYS]) if (ics.text.includes(s)) found.push(`the calendar feed gives out ${s}`);
    await call(`/api/keys/${cal.json.id}`, { as: 'user', method: 'DELETE' });
    assert(!found.length, [...new Set(found)].join('\n'));
    // Not vacuous: the pipeline was really read, so the probes really went past finstats.
    const asked = await (await fetch(`${ARR}/__seen`)).json();
    for (const p of ['/sonarr/api/v3/history', '/radarr/api/v3/queue', '/seerr/api/v1/request']) assert(asked.some((a) => a.path.startsWith(p)), `finstats never read ${p}, so this proves nothing`);
  } finally { await settle(); }
});

await check('…and finstats does not keep them either: none is anywhere in the database or a backup', async () => {
  const dump = sqlBig('.dump');
  const kept = ARR_PROBES.filter((s) => dump.includes(s));
  assert(!kept.length, `the database holds ${kept.join(', ')}: ${(dump.split('\n').find((l) => kept.some((s) => l.includes(s))) || '').slice(0, 160)}`);
});

await check('a service’s key is sent only where an administrator pointed a service, and to no other kind of destination', async () => {
  // The base paths the suite points services at, /moved and /nothing included (the api stage's redirect and
  // not-found cases); that a redirect is never followed with the key is the api stage's own check.
  const asked = await (await fetch(`${ARR}/__seen`)).json();
  const stray = asked.filter((a) => a.hasKey && !/^\/(sonarr|radarr|radarr4k|seerr|moved|nothing)\//.test(a.path));
  assert(!stray.length, `a key was sent to ${stray.map((a) => a.path).join(', ')}`);
  const sink = await (await fetch(`${SINK}/qa/seen`)).json();
  const leaked = JSON.stringify(sink).match(new RegExp(ARR_KEYS.join('|'), 'g'));
  assert(!leaked, `a notification carried ${leaked}`);
  const jf = (await (await fetch(`${JF}/qa/requests`)).json()).requests.filter((r) => ARR_KEYS.some((k) => r.includes(k)));
  assert(!jf.length, `Jellyfin was sent ${jf[0]}`);
});

await check('the poster proxy serves only what finstats listed: any other id asks the service nothing', async () => {
  const before = (await (await fetch(`${ARR}/__seen`)).json()).length;
  const svc = sql("select id from services where kind = 'sonarr' order by id limit 1"), seerr = sql("select id from services where kind = 'seerr' limit 1");
  const bad = [];
  for (const [s, m] of [[svc, 999999], [svc, -1], [svc, 0], [seerr, 11], ['999', 11], [svc, '11%2f..%2f..%2fapi%2fv3%2fconfig%2fhost'], [svc, '9223372036854775807'], [svc, '99999999999999999999']]) {
    const r = await call(`/api/img/arr/${s}/${m}`, { as: 'user', raw: true });
    if (r.status === 200) bad.push(`/img/arr/${s}/${m} → 200`);
  }
  const after = (await (await fetch(`${ARR}/__seen`)).json()).slice(before).filter((a) => /mediacover|config|system/i.test(a.path));
  assert(!bad.length && !after.length, [...bad, ...after.map((a) => `the service was asked ${a.path}`)].join('\n'));
});

// ---------------------------------------------------------------------------------------------------
section('A bad user writes nothing but their own rows');

// Every write the API has, sent by somebody who may sign in and nothing more, and by nobody at all, each with
// a body an administrator's request would carry, so a missing permission check shows up as a write rather
// than hiding behind a 400. Then the whole database is compared with what it was: the only rows allowed to
// differ are the caller's own (their keys, their seen marks) and new lines in the audit log.
const OWN = { api_keys: 'user_id', key_templates: 'user_id', manual_seen: 'user_id', watchlist: 'user_id', public_profiles: 'user_id', sessions: 'user_id', notify_targets: 'owner_id', appearance: 'user_id', welcomed: 'user_id' };
const TABLES = sql("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name").split('\n');
const tableState = (t) => {
  const where = OWN[t] ? `where coalesce(${OWN[t]}, '') <> '${USER}'` : t === 'audit' ? `where id <= ${auditMax}` : '';
  return sha(sqlBig(`select * from "${t}" ${where}`).split('\n').sort().join('\n'));
};
let auditMax = 0;
const dbState = () => Object.fromEntries(TABLES.map((t) => [t, tableState(t)]));
// Quiet: nothing playing, and none of finstats' own jobs running, since a start-up job finishing mid-sweep writes task_runs.
const quietly = async () => {
  await fetch(`${JF}/qa/idle?on=1`);
  await until('the collector to have closed its plays', () => sql('select count(*) from playbacks where active = 1') === '0', 20000);
  await until('finstats\' own jobs to be idle', async () => !(await call('/api/tasks')).json.tasks.some((t) => t.state === 'running'), 60000);
};

await check('the database hash sweep sees what it claims to: the tables that matter hold still on their own', async () => {
  await quietly();
  auditMax = Number(sql('select coalesce(max(id), 0) from audit'));
  const a = dbState(); await new Promise((r) => setTimeout(r, 3000)); const b = dbState();
  const noisy = TABLES.filter((t) => a[t] !== b[t]);
  const vital = ['users', 'user_permissions', 'settings', 'services', 'api_keys', 'sessions', 'public_profiles', 'manual_seen', 'watchlist', 'notify_targets', 'security_alerts', 'playbacks', 'playback_events', 'items', 'backups'].filter((t) => noisy.includes(t));
  assert(!vital.length, `these change with nobody doing anything, so the sweep cannot judge them: ${vital.join(', ')}`);
  return `${TABLES.length} tables${noisy.length ? `; moving on their own: ${noisy.join(', ')}` : ''}`;
});

const writeRoutes = () => {
  const out = [];
  for (const m of readFileSync(new URL('api.rs', SRC), 'utf8').matchAll(/\.route\("([^"]+)",\s*(.+)\)\s*$/gm))
    for (const h of m[2].matchAll(/\b(post|put|delete)\(/g)) out.push(`${h[1].toUpperCase()} /api${m[1]}`);
  return out;
};
await check('every write the API has, by somebody who may only sign in and by nobody, changes no row but the caller’s own', async () => {
  await grant(USER, ['sign_in']);
  const adminKey = await mint('qa sweep target');
  const target = await call('/api/notifications/targets', { method: 'POST', body: { scope: 'server', kind: 'webhook', name: 'QA sweep', url: `${SINK}/hook`, events: ['new_items'] } });
  eq((await call('/api/backups', { method: 'POST', body: {} })).status, 202); await waitForTask('backup');
  const backup = (await ok('/api/backups')).backups[0].name;
  const alert = sql('select coalesce(max(id), 1) from security_alerts');
  const play = sql(`select id from playbacks where user_id = '${ADMIN}' order by id desc limit 1`);
  assert(/^\d+$/.test(play), 'the administrator has no play for somebody else to reach for');
  const svc = sql("select id from services order by id limit 1");
  const adminTemplate = await call('/api/keys/templates', { method: 'POST', body: { name: 'QA sweep theirs', permissions: ['recap:read'], people: 'me' } });
  // The administrator's own entry: somebody else must not be able to take it off.
  const film = sql("select id from items where type = 'Movie' order by id limit 1");
  const theirs = (await call('/api/me/watchlist', { method: 'POST', body: { item_id: film } })).json.id;
  const gz = new Uint8Array(zlib.gzipSync(Buffer.from([JSON.stringify({ finstats_backup: 1, version: '1.0.0', counts: {} }),
    JSON.stringify({ t: 'user_permissions', r: { user_id: USER, permissions: '["manage"]', updated_at: 1 } })].join('\n') + '\n')));
  const jellystat = new TextEncoder().encode([{ type: 'table', table: 'jf_users' }, { type: 'row', data: { Id: bare(USER), Name: 'sam', IsAdministrator: true } }].map((l) => JSON.stringify(l)).join('\n') + '\n');
  const SWEEP = [
    ['POST', '/api/setup/test', { url: 'http://127.0.0.1:1' }], ['POST', '/api/setup', { url: 'http://127.0.0.1:1', username: 'x', password: 'y' }],
    ['POST', '/api/keys', { name: 'qa sweep own', permissions: ['recap:read'], people: 'me' }], ['DELETE', `/api/keys/${adminKey.json.id}`],
    ['PUT', `/api/keys/${adminKey.json.id}`, { name: 'mine now', permissions: ['recap:read'], people: 'me' }], ['POST', `/api/keys/${adminKey.json.id}/roll`, {}],
    // The administrator's own template: somebody else's is not there to remove, and one of the caller's own is the caller's.
    ['POST', '/api/keys/templates', { name: 'qa sweep own', permissions: ['recap:read'], people: 'me' }], ['DELETE', `/api/keys/templates/${adminTemplate.json.id}`],
    ['POST', '/api/me/seen', { item_ids: [episode], seen: true }], ['PUT', '/api/me/public-profile', { published: true, display_name: 'x', show_avatar: true, sections: { totals: true } }],
    ['POST', '/api/me/public-profile/reset', {}], ['DELETE', `/api/public-profiles/${ADMIN}`], ['DELETE', `/api/public-profiles/${bare(ADMIN)}`],
    ['POST', '/api/me/watchlist', { item_id: film, user_id: ADMIN }], ['POST', '/api/me/watchlist', { item_id: bare(film), user_id: bare(ADMIN) }], ['DELETE', `/api/me/watchlist/${theirs}`],
    ['PUT', '/api/me/appearance', { finui_preset: '0101', user_id: ADMIN }], ['PUT', '/api/me/appearance', { finui_preset: '0101', user_id: bare(ADMIN) }], ['PUT', '/api/me/welcomed', { user_id: ADMIN }], ['PUT', '/api/me/welcomed', { user_id: bare(ADMIN) }],
    ['PUT', `/api/activity/${play}`, { deleted: true }],
    ['POST', '/api/security/alerts/resolve-all', {}], ['POST', `/api/security/alerts/${alert}/resolve`, { note: 'x', mute: true }], ['POST', `/api/security/alerts/${alert}/reopen`, {}], ['POST', '/api/security/database', {}],
    ['POST', '/api/notifications/targets', { scope: 'server', kind: 'webhook', url: 'https://example.com/x' }], ['PUT', `/api/notifications/targets/${target.json.target.id}`, { name: 'mine', enabled: false }],
    ['DELETE', `/api/notifications/targets/${target.json.target.id}`], ['POST', `/api/notifications/targets/${target.json.target.id}/test`, {}],
    ['PUT', '/api/settings', { min_play_s: 42, allow_user_login: false, default_permissions: ['manage'] }], ['POST', '/api/settings/public-ip', {}],
    ['PUT', '/api/permissions/defaults', { permissions: ['manage'] }], ['PUT', `/api/permissions/users/${USER}`, { permissions: ['manage'] }], ['PUT', `/api/permissions/users/${MARIA}`, { permissions: ['manage'] }],
    ['PUT', `/api/permissions/users/${bare(USER)}`, { permissions: ['manage'] }], ['PUT', `/api/permissions/users/${bare(MARIA)}`, { permissions: ['manage'] }],
    ['POST', '/api/services', { kind: 'sonarr', name: 'Mine', url: `${ARR}/sonarr`, secret: 'qa-sonarr-key' }], ['POST', '/api/services/test', { kind: 'sonarr', url: `${ARR}/sonarr`, secret: 'qa-sonarr-key' }],
    ['PUT', `/api/services/${svc}`, { name: 'Mine', url: 'http://203.0.113.9/' }], ['DELETE', `/api/services/${svc}`],
    ['POST', '/api/tasks/sync_users/run', {}], ['POST', '/api/tasks/sync_libraries/run', {}],
    ['PUT', '/api/tasks/sync_users/triggers', { triggers: [] }], ['DELETE', '/api/tasks/sync_users/triggers'],
    ['POST', '/api/import/jellystat', jellystat], ['POST', '/api/import/streamystats', new TextEncoder().encode('{"sessions":[]}')],
    ['POST', '/api/import/tautulli', new TextEncoder().encode('SQLite format 3\u0000')], ['DELETE', '/api/import/tautulli'],
    ['POST', '/api/import/tautulli/run', { wires: [{ plex_user_id: 1, jellyfin_user_id: USER }] }], ['POST', '/api/import/tautulli/run', { wires: [{ plex_user_id: 1, jellyfin_user_id: bare(USER) }] }],
    ['POST', '/api/import/tautulli/misplaced', { trash: true }],
    ['POST', '/api/library/locate', { from: 'nothing-missing', to: 'nothing-here' }],
    ['POST', '/api/library/health/dismiss', { key: 'gap:nothing:1', note: 'x' }], ['POST', '/api/library/health/undismiss', { key: 'gap:nothing:1' }],
    ['POST', '/api/backups', {}], ['POST', '/api/backups/restore', gz], ['POST', `/api/backups/${backup}/restore`, {}], ['PUT', `/api/backups/${backup}`, { deleted: true }],
  ];
  const covered = new Set(SWEEP.map(([m, p]) => `${m} ${p.replace(/\?.*/, '')}`.replace(/\/(?:[1-9]\d*:)?[0-9a-f]{32}(?=\/|$)/g, '/{id}').replace(backup, '{name}')
    .replace(/(keys|templates|targets|activity|services|alerts|watchlist)\/\d+/, '$1/{id}').replace(/tasks\/[a-z_]+\/(run|triggers)/, 'tasks/{id}/$1')));
  const norm = (r) => r.replace(/\{[a-z_]+\}/g, (x) => (x === '{name}' ? '{name}' : '{id}'));
  const missing = writeRoutes().filter((r) => !r.includes('/auth/') && !covered.has(norm(r)));
  assert(!missing.length, `writes the sweep never sends: ${missing.join(', ')}`);

  await quietly();
  auditMax = Number(sql('select coalesce(max(id), 0) from audit'));
  const before = dbState();
  const backupsBefore = readdirSync(`${process.env.QA_DATA}/backups`).sort().join(' ');
  const statuses = [];
  for (const as of ['user', null]) for (const [method, path, body] of SWEEP) {
    const opts = { as, method, body };
    if (body instanceof Uint8Array) opts.headers = { 'Content-Type': 'application/octet-stream' };
    const r = await call(path, opts);
    statuses.push(`${as || 'nobody'} ${method} ${path.slice(0, 40)} → ${r.status}`);
  }
  await new Promise((r) => setTimeout(r, 800));                      // anything a slipped-through write started, finished
  const after = dbState();
  const changed = TABLES.filter((t) => before[t] !== after[t]);
  const backupsAfter = readdirSync(`${process.env.QA_DATA}/backups`).sort().join(' ');
  // What the caller may do to their own rows, and nothing else of theirs either: no grants, still.
  const own = sql(`select coalesce(permissions, '') from user_permissions where user_id = '${USER}'`);
  try {
    assert(!changed.length && backupsAfter === backupsBefore, `a bad user changed: ${[...changed, ...(backupsAfter !== backupsBefore ? ['the backups folder'] : [])].join(', ')}\n${statuses.filter((s) => /→ 2/.test(s)).join('\n')}`);
    eq(own, '["sign_in"]', 'the caller’s own grants');
    eq((await call('/api/permissions', bearer(adminKey.json.key))).status, 200, 'the administrator’s key');
  } finally {
    await call(`/api/keys/${adminKey.json.id}`, { method: 'DELETE' });
    await call(`/api/notifications/targets/${target.json.target.id}`, { method: 'DELETE' });
    await call(`/api/keys/templates/${adminTemplate.json.id}`, { method: 'DELETE' });
    for (const t of (await ok('/api/keys/permissions', { as: 'user' })).saved) await call(`/api/keys/templates/${t.id}`, { as: 'user', method: 'DELETE' });
    for (const k of (await ok('/api/keys', { as: 'user' })).keys) await call(`/api/keys/${k.id}`, { as: 'user', method: 'DELETE' });
    await call('/api/me/seen', { as: 'user', method: 'POST', body: { item_ids: [episode], seen: false } });
    for (const e of (await ok('/api/me/watchlist/keys', { as: 'user' })).entries) await call(`/api/me/watchlist/${e.id}`, { as: 'user', method: 'DELETE' });
    await call(`/api/me/watchlist/${theirs}`, { method: 'DELETE' });
    await call(`/api/backups/${backup}`, { method: 'PUT', body: { deleted: true } });
    await fetch(`${JF}/qa/idle?on=0`);
  }
  return `${SWEEP.length} writes × 2, ${TABLES.length} tables compared`;
});

// ---------------------------------------------------------------------------------------------------
section('A Jellyfin app that reports anything: finstats keeps counting everybody');

// In a real Jellyfin the app a person uses reports its own name, its device's name, where it is in the file,
// which audio and subtitle track it plays and whether it is paused. A person can run an app that says
// whatever it likes. Nothing it says may stop finstats counting everybody else, crash a page, or reach past
// the end of anything: every value here has broken a program somewhere.
const HUGE = '𝕏'.repeat(3000) + 'é'.repeat(3000);
const WEIRD = ['\u0000\u0007\u001b[31m', '‮⁦reversed', 'Z̷̢̛̖̗a̵l̶g̷o̸'.repeat(200), '<qa-xss>QAXSS</qa-xss>', '%s%n%x', '../../etc/passwd', '😀'.repeat(1000), HUGE];
const hostile = (n, over) => {
  const movieId = movie(), ep = sql("select id || '|' || coalesce(series_id, '') from items where type = 'Episode' and series_id is not null limit 1").split('|');
  const item = n % 2 ? { Id: movieId, Name: 'x', Type: 'Movie', RunTimeTicks: 6e10 } : { Id: ep[0], Name: 'x', Type: 'Episode', SeriesId: ep[1], SeriesName: 'x', ParentIndexNumber: 1, IndexNumber: 1, RunTimeTicks: 3e10 };
  return { Id: sha(`hostile${n}`).slice(0, 32), UserId: USER, UserName: 'sam', Client: WEIRD[n % WEIRD.length], DeviceName: WEIRD[(n + 3) % WEIRD.length],
    DeviceId: `hostile-${n}`, ApplicationVersion: WEIRD[(n + 5) % WEIRD.length], RemoteEndPoint: ['not-an-ip', '999.1.1.1', '[::1]:80', 'x'.repeat(5000), '203.0.113.99'][n % 5],
    NowPlayingItem: { ...item, Container: 'mkv', MediaStreams: [{ Type: 'Video', Codec: 'h264', Width: -1, Height: 1e9, Index: -1 }, { Type: 'Audio', Codec: '', Channels: -2, Index: 99999, Language: HUGE }] },
    PlayState: { PositionTicks: 0, IsPaused: false, PlayMethod: 'DirectPlay', AudioStreamIndex: 1, SubtitleStreamIndex: -1, ...over },
    TranscodingInfo: n % 3 ? undefined : { Width: -1, Height: 1e9, Bitrate: -5, CompletionPercentage: 1e308, TranscodeReasons: ['<b>', 'x'.repeat(10000)], VideoCodec: HUGE, AudioChannels: -1 } };
};
const PHASES = [
  [{ PositionTicks: -1e11 }, { PositionTicks: 1e308 }, { PositionTicks: 12345.678 }, { PositionTicks: '5000' }, { PositionTicks: null }, { AudioStreamIndex: 99999, SubtitleStreamIndex: 99999 },
    { AudioStreamIndex: -7, SubtitleStreamIndex: -2 }, { AudioStreamIndex: 2 ** 53, SubtitleStreamIndex: 1e300 }, { IsPaused: 'yes' }, { PlayMethod: 'Hax' }, { PlayMethod: 12 }, { IsPaused: null, PlayMethod: '' }],
  [{ PositionTicks: 9e15 }, { PositionTicks: -1 }, { PositionTicks: 0 }, { PositionTicks: 1e308 }, { PositionTicks: -1e18 }, { AudioStreamIndex: 0, SubtitleStreamIndex: 1 },
    { AudioStreamIndex: 1, SubtitleStreamIndex: 99999 }, { AudioStreamIndex: -1, SubtitleStreamIndex: 0 }, { IsPaused: true }, { PlayMethod: 'Transcode' }, { PlayMethod: 'DirectStream' }, { IsPaused: false, PositionTicks: 3e10 }],
];
await check('an app reporting nonsense (positions, tracks, names, addresses) never stops the counting or breaks a page', async () => {
  await fetch(`${JF}/qa/idle?on=0`);
  const others = () => Number(sql(`select coalesce(sum(duration_s), 0) from playbacks where active = 1 and user_id <> '${USER}'`));
  await until('the two ordinary streams to be counted', () => others() > 0, 20000);
  const logBefore = readFileSync(process.env.QA_LOG, 'utf8').length;
  try {
    // Counting is judged by what finstats itself reports as playing: alex's position has to keep moving while the
    // hostile app is connected (the rows are refreshed every 30 s, far too slowly to judge a few seconds by).
    const alexAt = async () => ((await ok('/api/now-playing')).sessions.find((x) => x.user_name === 'alex') || {}).position_s;
    for (const phase of PHASES) {
      const list = phase.map((over, n) => hostile(n, over));
      const r = await fetch(`${JF}/qa/extra`, { method: 'POST', body: JSON.stringify(list) });
      assert(r.ok, 'the pretend Jellyfin took no extra sessions');
      await new Promise((res) => setTimeout(res, 2500));
      const a = await alexAt(); await new Promise((res) => setTimeout(res, 2500)); const b = await alexAt();
      assert(a != null && b != null && b > a, `with the hostile app connected, alex stopped being counted (${a} → ${b})`);
      const live = (await ok('/api/now-playing')).sessions.filter((x) => x.user_id === USER).length;
      assert(live > 0, 'none of the hostile sessions is in now-playing: the whole list was thrown away');
    }
    const pages = ['/api/now-playing', '/api/summary', '/api/activity?days=0&per_page=100', `/api/users/${USER}?days=0`, '/api/stats/overview?days=0', '/api/stats/playback?days=0',
      '/api/stats/insights?days=0', '/api/stats/heatmap?days=0', '/api/stats/files?days=0', '/api/stats/groups?days=0', `/api/items/${movie()}?days=0`, '/api/security?days=0',
      '/api/recap?year=last12', `/api/users/${USER}/timeline`, '/api/server', '/api/events'];
    const broken = [];
    for (const p of pages) { const x = await call(p); if (x.status !== 200) broken.push(`${p} → ${x.status} ${x.text.slice(0, 80)}`); }
    const hostileRows = sql(`select count(*) from playbacks where user_id = '${USER}' and device_id like 'hostile-%'`);
    assert(Number(hostileRows) > 0, 'none of the hostile plays was recorded, so the pages above were never asked to show one');
    const insane = sql(`select count(*) from playbacks where device_id like 'hostile-%' and (duration_s < 0 or paused_s < 0 or duration_s > 3600 or typeof(position_s) not in ('integer', 'null'))`);
    const log = readFileSync(process.env.QA_LOG, 'utf8').slice(logBefore);
    const panics = log.split('\n').filter((l) => /panicked|ERROR/.test(l));
    assert(!broken.length && insane === '0' && !panics.length, [...broken, ...(insane !== '0' ? [`${insane} hostile play(s) stored with an impossible length or position`] : []), ...panics.slice(0, 5)].join('\n'));
    return `${hostileRows} hostile plays recorded, ${pages.length} pages fine`;
  } finally {
    await fetch(`${JF}/qa/extra`, { method: 'POST', body: '[]' });
  }
});

await check('a Jellyfin that writes another server’s number in front of a person or a title is not believed: the play is this server’s, and nobody’s but its own odd id’s', async () => {
  // Which server an id belongs to is finstats' to say. A session naming sam as `2:<sam>` and the film as `3:<film>` used to
  // be kept just so: a play of two servers finstats does not follow. Said as written here, with nothing taken off.
  const film = movie();
  const odd = { Id: 'qa-other-server-session', UserId: `2:${bare(USER)}`, UserName: 'sam', Client: 'Jellyfin Web', DeviceName: 'QA laptop', DeviceId: 'qa-other-server-device', ApplicationVersion: '10.11.0', RemoteEndPoint: '192.168.1.10',
    NowPlayingItem: { Id: `3:${bare(film)}`, Name: 'Named with a server', Type: 'Movie', RunTimeTicks: 6e10 }, PlayState: { PositionTicks: 0, IsPaused: false, PlayMethod: 'DirectPlay' } };
  const samsPlays = () => sql(`select count(*) from playbacks where user_id = '${USER}'`);
  const before = { plays: samsPlays(), people: sql('select group_concat(id, \' \') from (select id from users order by id)') };
  const said = await asWritten(`${JF}/qa/extra`, { method: 'POST', body: JSON.stringify([odd]) });
  assert(said.ok, 'the pretend Jellyfin took no extra session');
  try {
    await until('the odd session to be recorded', () => sql("select count(*) from playbacks where device_id = 'qa-other-server-device'") !== '0', 20000);
    eq(sql("select user_id || ' ' || item_id || ' ' || server_id from playbacks where device_id = 'qa-other-server-device'"), `1:2:${bare(USER)} 1:3:${bare(film)} 1`, 'the play, under the server it came from');
    const live = (await ok('/api/now-playing')).sessions.filter((x) => x.key.startsWith('qa-other-server'));
    eq(live.map((x) => [x.user_id, x.item_id]), [[`1:2:${bare(USER)}`, `1:3:${bare(film)}`]], 'the stream, as an administrator is shown it');
    eq(samsPlays(), before.plays, 'sam gained a play that was said to be another server’s sam’s');
    assert(!(await ok('/api/now-playing', { as: 'user' })).sessions.some((x) => x.key.startsWith('qa-other-server')), 'sam is shown it as one of his own streams');
    eq(sql('select group_concat(id, \' \') from (select id from users order by id)'), before.people, 'the session made somebody');
    eq(sql("select count(*) from playbacks where server_id <> 1"), '0', 'a play of a server finstats does not follow');
    for (const p of [`/api/items/3:${bare(film)}?days=0`, `/api/users/2:${bare(USER)}?days=0`]) eq((await call(p)).status, 404, p);
  } finally {
    await asWritten(`${JF}/qa/extra`, { method: 'POST', body: '[]' });
    await until('the odd play to end', () => sql("select count(*) from playbacks where device_id = 'qa-other-server-device' and active = 1") === '0', 20000);
  }
});

await check('…and when that app goes away its plays end like any other', async () => {
  await until('the hostile plays to end', () => sql("select count(*) from playbacks where device_id like 'hostile-%' and active = 1") === '0', 20000);
  const x = await call(`/api/users/${USER}?days=0`);
  eq(x.status, 200);
});

// ---------------------------------------------------------------------------------------------------
section('Signing in again and again');

await check('three hundred sign-ins by one person leave a bounded number of sessions, the newest working', async () => {
  // A session is a row kept for 30 days. Somebody with a password can sign in in a loop, and nothing bounded how
  // many rows that left: a table, and a disk, filled by one person with nothing but their own login.
  const tokens = [];
  for (let i = 0; i < 300; i++) {
    const r = await from(`127.0.2.${(i % 250) + 1}`, '/api/auth/login', { body: { username: 'maria', password: PASSWORD } });
    eq(r.status, 200, `sign-in ${i + 1}: ${r.text}`);
    tokens.push(tokenOf(r));
  }
  const n = Number(sql(`select count(*) from sessions where user_id = '${MARIA}'`));
  // Hers are counted where FinStats keeps them: none under any other id of hers, and at least the one that works.
  eq(sql(`select count(*) from sessions where user_id like '%${bare(MARIA)}'`), String(n), 'sessions of hers under another id');
  assert(n >= 1 && n <= 50, `${n} sessions kept for one person`);
  eq((await call('/api/auth/me', session(tokens.at(-1)))).status, 200, 'the newest session');
  eq((await call('/api/auth/me', session(tokens[0]))).status, 401, 'the oldest session is still open');
  return `${n} kept`;
});

await check('somebody Jellyfin keeps home is kept home on every request, and a proxy nobody named leaves no address to judge by', async () => {
  // Checked only at sign-in, a cookie or key carried out of the house opened everything from anywhere; and behind a proxy
  // FinStats does not believe every request was the proxy's private address, home for everybody (fifth pass #7).
  await policy('maria', 'remote=0');
  try {
    await syncUsersUntil('maria to be kept home in finstats', () => sql(`select remote_access from users where id = '${MARIA}'`) === '0');
    const { token } = await signIn('maria');
    eq((await call('/api/auth/me', session(token))).status, 200, 'from this machine, which is home');
    const k = await mint('qa maria', { ...session(token) });
    eq(k.status, 201, k.text);
    const forwarded = { 'X-Forwarded-For': '203.0.113.5' };
    eq((await call('/api/auth/me', session(token, forwarded))).status, 401, 'her cookie through a proxy nobody named');
    eq((await call('/api/auth/me', { as: null, headers: { Authorization: 'Bearer ' + k.json.key, ...forwarded } })).status, 401, 'her key through a proxy nobody named');
    eq((await call('/api/auth/me', bearer(k.json.key))).status, 200, 'her key from home');
    eq((await from('127.0.5.20', '/api/auth/login', { body: { username: 'maria', password: PASSWORD }, headers: forwarded })).status, 403, 'a sign-in through a proxy nobody named');
    await call(`/api/keys/${k.json.id}`, { ...session(token), method: 'DELETE' });
  } finally {
    await policy('maria', 'remote=1');
    await syncUsersUntil('maria to be let out again', () => sql(`select remote_access from users where id = '${MARIA}'`) === '1');
  }
});

await check('an administrator’s key cannot switch off what watches for a leaked key, or the backups that would undo it', async () => {
  // Revoking a key must take back everything it did; each of these outlived it (fifth pass #9).
  const made = await mint('qa watcher');
  eq(made.status, 201, made.text);
  const key = bearer(made.json.key);
  try {
    const now = await ok('/api/settings');
    const other = (n) => (n === 1 ? 2 : 1);
    for (const body of [{ backup_keep: other(now.backup_keep) }, { backup_every_d: other(now.backup_every_d) }, { merge_window_s: now.merge_window_s === 3600 ? 1800 : 3600 }, { home_addresses: ['203.0.113.66'] }, { travel_speed_kmh: now.travel_speed_kmh + 1 }, { schedules: { sync_events: [] } }])
      eq((await call('/api/settings', { ...key, method: 'PUT', body })).status, 403, JSON.stringify(body));
    for (const job of ['sync_users', 'sync_events', 'backup']) {
      eq((await call(`/api/tasks/${job}/triggers`, { ...key, method: 'PUT', body: { triggers: [] } })).status, 403, `${job}'s schedule`);
      eq((await call(`/api/tasks/${job}/triggers`, { ...key, method: 'DELETE' })).status, 403, `${job}'s schedule reset`);
    }
    eq((await call('/api/security/alerts/resolve-all', { ...key, method: 'POST', body: {} })).status, 403, 'every alert resolved');
    eq((await call('/api/security/alerts/1/resolve', { ...key, method: 'POST', body: { mute: true } })).status, 403, 'an alert muted');
    eq((await call(`/api/backups/${BACKUP}`, { ...key, method: 'PUT', body: { deleted: true } })).status, 403, 'a backup into the trash');
    sqlw(`INSERT INTO notify_targets(id, kind, name, url, created_at) VALUES (90501, 'webhook', 'qa watched', 'https://example.com/hook', strftime('%s','now'))`);
    try { eq((await call('/api/notifications/targets/90501', { ...key, method: 'DELETE' })).status, 403, 'the server destination removed'); }
    finally { sqlw('DELETE FROM notify_targets WHERE id = 90501'); }
    eq((await call('/api/settings', { ...key, method: 'PUT', body: { sync_interval_h: now.sync_interval_h, backup_keep: now.backup_keep } })).status, 200, 'an ordinary setting, and a watched one unchanged');
  } finally { await call(`/api/keys/${made.json.id}`, { method: 'DELETE' }); }
});

await check('with an https public address only the __Host- cookie is taken, and every new session is an https one', async () => {
  // The mark of where a session began was chosen by the sign-in that made it: signed in without an Origin behind a proxy
  // that says nothing, a session was a plain one, which a sibling host could toss into a browser (fifth pass #12).
  const { token } = await signIn('maria');
  const host = (t) => ({ as: null, headers: { Cookie: `__Host-finstats_session=${t}` } });
  const admin = process.env.ADMIN_TOKEN;
  eq((await call('/api/settings', { method: 'PUT', body: { public_url: 'https://stats.example.com' } })).status, 200);
  try {
    // Asked for at the public address (a proxy that passes the Host on, and says nothing of https).
    const at = { Host: 'stats.example.com' };
    const me = (cookie, headers = at) => from('127.0.5.31', '/api/auth/me', { method: 'GET', origin: false, headers: { Cookie: cookie, ...headers } });
    eq((await me(`finstats_session=${token}`)).status, 401, 'a plain cookie asked for at the https public address');
    eq((await me(`__Host-finstats_session=${token}`)).status, 200, 'the same session under the __Host- name');
    // The same install reached over plain http inside the house holds no __Host- cookie: the plain one is still taken.
    eq((await call('/api/auth/me', session(token))).status, 200, 'a plain cookie over http at the address inside the house');
    const r = await from('127.0.5.30', '/api/auth/login', { body: { username: 'maria', password: PASSWORD }, origin: false, headers: at });
    eq(r.status, 200, r.text);
    assert(/^__Host-finstats_session=h/.test(String(r.headers['set-cookie'])), `a sign-in at the public address with no word of https: ${r.headers['set-cookie']}`);
  } finally {
    eq((await call('/api/settings', { ...host(admin), method: 'PUT', body: { public_url: '' } })).status, 200, 'putting the public address back');
  }
});

await check('sixty refusals of names that are nobody, from six addresses, do not stop somebody else signing in', async () => {
  // The server's minute counted every refusal, those never put to Jellyfin too: invented names from a handful of
  // addresses kept everybody from signing in, at no cost to the guesser and none to Jellyfin (fifth pass #4). Names are
  // refused here only once the users have been read.
  const run = await call('/api/tasks/sync_users/run', { method: 'POST', body: {} });
  assert([202, 409].includes(run.status), `starting the users read → ${run.status} ${run.text}`);
  eq((await waitForTask('sync_users')).state, 'ok', 'the users read');
  // Kept by the scheduler's next round, at most a minute on: in a whole run it is long since there.
  await until('the users read to be kept', () => sql("select count(*) from task_runs where task = 'sync_users' and state = 'ok'") === '1', 75000);
  for (let a = 1; a <= 6; a++) for (let i = 0; i < 10; i++) {
    const r = await from(`127.0.5.${a}`, '/api/auth/login', { body: { username: `nobody-${a}-${i}`, password: 'x' } });
    eq(r.status, 401, `refusing an invented name: ${r.text}`);
  }
  const r = await from('127.0.5.7', '/api/auth/login', { body: { username: 'maria', password: PASSWORD } });
  eq(r.status, 200, `a real sign-in from another address: ${r.text}`);
});

await check('a hundred guesses at once from ten addresses put no more than the server’s minute to Jellyfin', async () => {
  // Checked only against failures already answered, every guess that arrived before the first answer found room: 500
  // at once all reached Jellyfin (fifth pass #5).
  const asked = async () => (await (await fetch(`${JF}/qa/logins`)).json()).asked;
  let before, answers, put = 0;
  // The wrong passwords of the checks before this one count in the same minute, and may still fill it: then none is put
  // to Jellyfin, which proves nothing, and the minute is let pass. From other addresses, since each has its ten tries.
  for (let round = 0; !put && round < 5; round++) {
    if (round) await new Promise((r) => setTimeout(r, 15000));
    before = await asked();
    answers = await Promise.all(Array.from({ length: 100 }, (_, n) => from(`127.0.6.${1 + round * 10 + Math.floor(n / 10)}`, '/api/auth/login', { body: { username: 'maria', password: `guess-${round}-${n}` } })));
    put = (await asked()) - before;
  }
  assert(put > 0 && put <= 60, `${put} of 100 guesses were put to Jellyfin`);
  // …and nobody is told which: a name that exists, put to Jellyfin or not, and one that does not get the same answer, or
  // sixty tries would say which names are somebody (the owner's decision, 2026-12-14).
  const invented = await Promise.all(Array.from({ length: 30 }, (_, n) => from(`127.0.7.${1 + (n % 5)}`, '/api/auth/login', { body: { username: 'nobody-by-this-name', password: `guess-${n}` } })));
  eq((await asked()) - before, put, 'an invented name was put to Jellyfin');
  const told = new Set([...answers, ...invented].map((r) => `${r.status} ${typeof r.body === 'string' ? r.body : JSON.stringify(r.body)}`));
  eq(told.size, 1, `the answers differ: ${[...told].join(' | ').slice(0, 300)}`); eq(answers[0].status, 401);
  return `${put} put to Jellyfin, every answer the same`;
});

// ---------------------------------------------------------------------------------------------------
section('Holding connections');

await check('550 requests that never send their body neither keep FinStats from answering nor hold a connection for good', async () => {
  // Only the head had a timer. A body promised and never sent held its connection for as long as the sender liked, and
  // 512 of them, from one host, took every connection FinStats serves: nobody could load a page (fifth pass #1).
  const u = new URL(BASE);
  const head = 'POST /api/auth/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{';
  const held = [];
    for (let a = 1; a <= 9; a++) for (let i = 0; i < (a === 1 ? 70 : 60); i++) {
    const s = net.connect({ host: u.hostname, port: Number(u.port), localAddress: `127.0.4.${a}` }, () => s.write(head));
    s.on('error', () => {});
    s.resume();
    held.push(s);
  }
  await new Promise((r) => setTimeout(r, 1000));
  const t0 = Date.now();
  let answered = false;
  while (Date.now() - t0 < 25000) {
    const r = await Promise.race([from('127.0.4.200', '/api/status', { method: 'GET' }), new Promise((res) => setTimeout(() => res({ status: 0 }), 2000))]);
    if (r.status === 200) { answered = true; break; }
    await new Promise((res) => setTimeout(res, 500));
  }
  const waited = Date.now() - t0;
  // Those that waited in the listen queue start their own grace when they are taken: two graces and a little.
  while (held.some((s) => !s.destroyed) && Date.now() - t0 < 45000) await new Promise((res) => setTimeout(res, 500));
  const still = held.filter((s) => !s.destroyed).length;
  held.forEach((s) => s.destroy());
  assert(answered, `/api/status did not answer in ${waited} ms beside 550 withheld bodies`);
  assert(still === 0, `${still} withheld bodies still held a connection after 45 s`);
  return `answered after ${(waited / 1000).toFixed(1)} s`;
});

// ---------------------------------------------------------------------------------------------------
section('API keys: what each permission opens, and what no key does (2.5.0)');

// The table itself, as the API describes it: one line per route, and what a key needs for it.
const API = await ok('/api/openapi.json');
const ROUTES = Object.entries(API.paths).flatMap(([path, ops]) => Object.entries(ops).map(([method, op]) => ({ method: method.toUpperCase(), path, needs: [op['x-finstats-permission']].flat().filter(Boolean),
  open: !op.security, session: !!op.security && !op.security.some((s) => 'key' in s) })));
const EVERY = (await ok('/api/keys/permissions')).groups.flatMap((g) => g.levels).map((l) => l.permission);
const others = sql(`select id from users where id <> '${ADMIN}'`).split('\n'), otherNames = sql(`select name from users where id <> '${ADMIN}'`).split('\n').filter((n) => n !== 'alex');
// One of somebody else's of everything a path can name, so a route that forgets whose it is has something to give away.
const theirPlay = sql(`select p.id from playbacks p where p.user_id = '${USER}' and p.active = 0 and p.deleted_at is null order by p.id desc limit 1`);
const theirItem = sql(`select coalesce(series_id, item_id) from playbacks where user_id = '${USER}' and item_type = 'Episode' and coalesce(series_id, '') in (select id from items where removed = 0) group by 1 order by count(*) desc limit 1`);
const REAL = { '/activity/{id}': theirPlay, '/users/{id}': USER, '/users/{id}/shows': USER, '/users/{id}/timeline': USER, '/items/{id}': theirItem, '/libraries/{id}': sql('select id from libraries where removed = 0 limit 1'), '/libraries/{id}/titles': sql('select id from libraries where removed = 0 limit 1'),
  '/people/{id}': sql('select person_id from item_people limit 1'), '/recap/cards/{chapter}': 'year' };
// A person's page with no id of anybody is somebody else's, which a key for one's own data is rightly refused: one's own.
const filled = (path, real, who) => '/api' + (who && path.startsWith('/users/{id}') ? path.replace('{id}', who) : path).replace(/\{[a-z_]+\}/g, () => (real && REAL[path]) || '0');
// Sent with nothing in it and about nothing that is there, so what is asked of each is only whether it lets the key in.
// Two would start work of their own: the location database is downloaded from the internet, and a backup is written.
const NOT_SENT = new Set(['POST /security/database']);
const knock = (r, key, real, who) => call(filled(r.path, real, who), { ...bearer(key), method: r.method, origin: false, ...(r.method === 'GET' ? {} : { body: {} }) });
// More keys than one person may hold at once, so each is made and let go.
const withKey = async (permissions, fn, opts = {}) => { const k = await mint('qa matrix', { permissions, people: 'everyone', ...opts }); eq(k.status, 201, `${permissions}: ${k.text}`); try { return await fn(k.json.key, k.json); } finally { await call(`/api/keys/${k.json.id}`, { as: opts.as || 'admin', method: 'DELETE' }); } };

await check('the description lists every route of the router, and what each takes', async () => {
  const wired = new Set();
  for (const m of readFileSync(new URL('api.rs', SRC), 'utf8').matchAll(/^\s*\.route\("([^"]+)",\s*(.+)\)\s*$/gm))
    if (!m[1].startsWith('/u/')) for (const h of m[2].matchAll(/\b(get|post|put|delete)\(/g)) wired.add(`${h[1].toUpperCase()} ${m[1]}`);
  eq(ROUTES.map((r) => `${r.method} ${r.path}`).sort(), [...wired].sort());
  for (const p of EVERY) assert(p === 'addresses:read' || ROUTES.some((r) => r.needs.includes(p)), `${p} opens nothing`);
  return `${ROUTES.length} routes, ${EVERY.length} permissions`;
});
await check('with one permission an administrator’s key is let into its own routes and refused at every other', async () => {
  const wrong = [];
  let asked = 0;
  for (const p of EVERY) await withKey([p], async (key) => {
    for (const r of ROUTES) {
      if (r.open) continue;
      const opens = !r.session && (!r.needs.length || r.needs.some((n) => n === p || n === p.replace(':edit', ':read')));
      if (opens && NOT_SENT.has(`${r.method} ${r.path}`)) continue;
      const got = await knock(r, key); asked++;
      if (opens ? [401, 403].includes(got.status) : got.status !== 403) wrong.push(`${p}: ${r.method} ${r.path} → ${got.status} ${got.text.slice(0, 90)}`);
      if (!opens && !r.session && !r.needs.some((n) => got.text.includes(`(${n})`))) wrong.push(`${p}: ${r.method} ${r.path} does not say what it needs: ${got.text.slice(0, 90)}`);
      if (got.status >= 500) wrong.push(`${p}: ${r.method} ${r.path} → ${got.status}`);
    }
  });
  assert(!wrong.length, wrong.slice(0, 30).join('\n'));
  return `${asked} requests`;
});
await check('a key with everything but a route’s permission is refused there, and a signed-in browser’s routes refuse even everything', async () => {
  const wrong = [];
  for (const p of EVERY) {
    const [group, level] = p.split(':');
    const rest = EVERY.filter((x) => x !== p && !(level === 'read' && x === `${group}:edit`));
    await withKey(rest, async (key) => {
      for (const r of ROUTES.filter((x) => x.needs.includes(p) && !x.needs.some((n) => rest.includes(n)))) {
        const got = await knock(r, key);
        if (got.status !== 403) wrong.push(`without ${p}: ${r.method} ${r.path} → ${got.status}`);
      }
    });
  }
  await withKey(EVERY, async (key) => { for (const r of ROUTES.filter((x) => x.session)) { const got = await knock(r, key); if (got.status !== 403) wrong.push(`${r.method} ${r.path} → ${got.status}`); } });
  assert(!wrong.length, wrong.join('\n'));
});
await check('the key of somebody who may only sign in opens nothing more than they do themselves', async () => {
  await grant(USER, ['sign_in']);
  const made = await mint('qa plain', { as: 'user' });
  // The same key as an upgrade leaves one that was `full`: every permission by name, for everybody.
  execFileSync('sqlite3', [process.env.QA_DB, `UPDATE api_keys SET permissions = '${JSON.stringify(EVERY)}', everyone = 1 WHERE id = ${made.json.id}`]);
  const wrong = [];
  const steady = (t) => t.replace(/"(fetched_at|at|now|generated_at|position_s|watched_s|progress|active_sessions|uptime_s|last_used_at|last_poll_at|size_bytes)":[^,}]*/g, '');
  try {
    for (const r of ROUTES.filter((x) => !x.open && !x.session && x.method === 'GET' && !['/keys/verify', '/live', '/calendar.ics', '/keys'].includes(x.path))) {
      const path = filled(r.path, true);
      const [key, own] = [await call(path, bearer(made.json.key)), await call(path, { as: 'user' })];
      if (key.status !== own.status) wrong.push(`${path}: ${key.status} with the key, ${own.status} signed in`);
      else if (key.status === 200 && steady(key.text) !== steady(own.text)) { const i = [...key.text].findIndex((c, n) => c !== own.text[n]); wrong.push(`${path} answers differently: …${key.text.slice(Math.max(0, i - 60), i + 60)}…`); }
    }
    for (const r of ROUTES.filter((x) => !x.open && !x.session && x.method !== 'GET')) {
      const got = await knock(r, made.json.key);
      if (!/^(watchlist|profile):/.test(r.needs[0]) && got.status !== 403) wrong.push(`${r.method} ${r.path} → ${got.status}`);
    }
  } finally { await call(`/api/keys/${made.json.id}`, { as: 'user', method: 'DELETE' }); }
  assert(!wrong.length, wrong.join('\n'));
});
await check('what a permission is said to take of its maker is all it takes: with that and no more, its key is let in', async () => {
  const GRANTS = ['see_everyone', 'see_network', 'see_server', 'see_downloads', 'notify', 'manage'];
  const sets = Array.from({ length: 2 ** GRANTS.length }, (_, n) => GRANTS.filter((_, i) => n & (1 << i))).sort((a, b) => a.length - b.length);
  const left = new Set(EVERY), wrong = [];
  try {
    for (const set of sets) {
      if (set.length > 3) break;
      await grant(USER, ['sign_in', ...set]);
      const mine = (await ok('/api/keys/permissions', { as: 'user' })).groups.flatMap((g) => g.levels).filter((l) => l.grantable && left.has(l.permission));
      for (const l of mine) {
        left.delete(l.permission);
        await withKey([l.permission], async (key) => {
          for (const r of ROUTES.filter((x) => x.needs.includes(l.permission) && !NOT_SENT.has(`${x.method} ${x.path}`))) {
            const got = await knock(r, key, false, USER);
            if ([401, 403].includes(got.status)) wrong.push(`${l.permission} with ${set.join('+') || 'nothing'}: ${r.method} ${r.path} → ${got.status} ${got.text.slice(0, 80)}`);
          }
        }, { as: 'user', people: l.everyone ? 'everyone' : 'me' });
      }
    }
  } finally { await settle(); }
  assert(!wrong.length, wrong.join('\n'));
  assert([...left].every((p) => /^(backups|audit|access|connections):/.test(p)), `nobody but an administrator can give ${[...left].join(', ')}`);
});
await check('an administrator’s key for their own data names nobody else, on any page it opens', async () => {
  const mine = EVERY.filter((p) => !(API.paths && ['backups', 'audit', 'access', 'security', 'imports'].includes(p.split(':')[0]) || p === 'library:edit'));
  const wrong = [];
  let read = 0;
  const company = sql(`select distinct o.user_id || '|' || u.name from playbacks m join playbacks o on o.group_id = m.group_id and o.user_id <> m.user_id join users u on u.id = o.user_id where m.user_id = '${ADMIN}'`).split('\n').filter(Boolean).map((l) => { const [id, name] = l.split('|'); return { id, name }; });
  assert(company.length && company.length < others.length, `${company.length} of ${others.length} others have watched with them, so names prove nothing`);
  // The same search, in what a key for everybody's data is answered: each of the others is found there by the 32 digits of
  // their id, in the form FinStats answers in. A search that finds nobody where everybody is proves nothing where nobody may be.
  await withKey(mine, async (key) => {
    const everybody = (await call('/api/users', bearer(key))).text + (await call('/api/activity?days=0&per_page=100', bearer(key))).text;
    const unseen = others.filter((id) => !everybody.includes(`"${id}"`));
    assert(others.length >= 4 && !unseen.length, `not found in what a key for everybody is answered, so the search below is blind to them: ${unseen.join(', ') || `only ${others.length} others`}`);
  });
  // A destination of sam's, a request and a key of theirs: things an administrator is shown with whose they are.
  await grant(USER, ['sign_in', 'notify']);
  const hook = await call('/api/notifications/targets', { as: 'user', method: 'POST', body: { scope: 'me', kind: 'ntfy', name: 'qa sam phone', url: 'https://ntfy.sh', topic: 'qa-sam-topic', events: ['new_items'] } });
  const samKey = await mint('qa sam key', { as: 'user' });
  try {
    await withKey(mine, async (key) => {
      for (const r of ROUTES.filter((x) => !x.open && !x.session && x.method === 'GET')) {
        const byPerson = ['/activity', '/recap', '/stats/overview', '/stats/top', '/users', '/upcoming', '/recap/cards/{chapter}'].includes(r.path);
        for (const q of ['', r.path === '/search' ? `?q=${otherNames[0]}` : null, byPerson ? `?user_id=${USER}` : null, byPerson ? `?user_id=${bare(USER)}` : null, r.path === '/recap' ? '?scope=server' : null].filter((x) => x !== null)) {
          const path = filled(r.path, true) + (r.path === '/search' && !q ? '?q=a' : q);
          const got = await call(path, bearer(key));
          if (got.status !== 200 || !got.json) continue;
          read++;
          // Who somebody watched with is part of their own plays, to everybody who sees only their own (`watched_with`, the
          // recap's companions, Together): those people's names, there and nowhere else, and nobody's they never watched with.
          const text = /^\/(recap|stats\/groups|activity|now-playing)/.test(r.path) ? company.reduce((t, c) => t.split(c.id).join('').split(`"${c.name}"`).join('""'), got.text) : got.text;
          for (const row of got.json.rows || []) if (row.user_id && row.user_id !== ADMIN) wrong.push(`${path} holds a play of ${row.user_name}`);
          // By the 32 digits Jellyfin gave them, which are in the id however it is written: with its server or without.
          for (const id of others) if (text.includes(bare(id))) wrong.push(`${path} holds ${sql(`select name from users where id = '${id}'`)}’s id: …${text.slice(Math.max(0, text.indexOf(bare(id)) - 80), text.indexOf(bare(id)) + 40)}…`);
          for (const n of otherNames) if (text.includes(`"${n}"`)) wrong.push(`${path} names ${n}: …${text.slice(Math.max(0, text.indexOf(`"${n}"`) - 80), text.indexOf(`"${n}"`) + 30)}…`);
          if (text.includes('qa sam ')) wrong.push(`${path} holds something of sam’s`);
        }
      }
      eq((await call(`/api/activity/${theirPlay}`, bearer(key))).status, 404, 'somebody else’s play');
      eq((await call('/api/recap?scope=server', bearer(key))).status, 403, 'the server’s year');
      for (const who of [USER, bare(USER)]) eq((await ok(`/api/recap?year=2025&user_id=${who}`, bearer(key))).scope.user_id, ADMIN, `somebody else’s year, asked as ${who}`);
      for (const who of [USER, bare(USER)]) for (const page of ['?days=0', '/shows', '/timeline']) eq((await call(`/api/users/${who}${page}`, bearer(key))).status, 403, `/api/users/${who}${page}`);
      eq((await call(`/api/activity/${theirPlay}`, { ...bearer(key), method: 'PUT', body: { deleted: true } })).status >= 400, true, 'somebody else’s play into the trash');
      if (hook.status === 200) eq((await call(`/api/notifications/targets/${hook.json.target.id}/test`, { ...bearer(key), method: 'POST', body: {} })).status, 403, 'a test to somebody else’s phone');
    }, { people: 'me' });
  } finally {
    if (hook.status === 200) await call(`/api/notifications/targets/${hook.json.target.id}`, { method: 'DELETE' });
    await call(`/api/keys/${samKey.json.id}`, { as: 'user', method: 'DELETE' });
    await settle();
  }
  assert(!wrong.length, [...new Set(wrong)].slice(0, 20).join('\n'));
  assert(read > 50, `only ${read} answers were read`);
  return `${read} answers`;
});
await check('a backup never holds a key: not its name, its hash, nor where it may be used from', async () => {
  await withKey(['activity:read'], async (key, k) => {
    eq((await call('/api/backups', { method: 'POST', body: {} })).status, 202); await waitForTask('backup');
    const name = (await ok('/api/backups')).backups[0].name;
    const text = zlib.gunzipSync(readFileSync(`${process.env.QA_DATA}/backups/${name}`)).toString('utf8');
    const rows = text.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.t !== 'audit');
    assert(!JSON.stringify(rows).includes('203.0.113.77') && !text.includes(key) && !text.includes(sha(key)) && !rows.some((r) => r.t === 'api_keys'), `key ${k.id} is in ${name}`);
    await call(`/api/backups/${name}`, { method: 'PUT', body: { deleted: true } });
  }, { ip_deny: ['203.0.113.77'] });
});

// The one backup this stage wrote, for the requests that needed one to name.
await call(`/api/backups/${BACKUP}`, { method: 'PUT', body: { deleted: true } });

// ---------------------------------------------------------------------------------------------------
section('An id is Jellyfin’s own wherever it leaves FinStats, and FinStats’ own wherever it is kept (2.5.0)');

await check('Jellyfin was asked about nobody and nothing by an id with a server in front, in everything this stage made FinStats ask', () => jellyfinWasAskedByItsOwnIds(JF));
await check('after everything above, every id in the database is one FinStats keeps: none without its server', () => everyIdIsKept());

finish();
