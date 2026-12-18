// A very small test runner: named checks, a pass/fail line each, a non-zero exit when anything failed.
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { ROOT } from './root.mjs';
export const BASE = process.env.BASE;

// Ids that carry their server (finstats 2.5.0, `ids.rs`). finstats keeps every id Jellyfin gave it with the server's
// number in front (`1:c41d77aa…`), and that is what the database and the API hold. Jellyfin itself knows only its own.
/** The id as Jellyfin has it. */
export const bare = (id) => String(id).replace(/^[1-9]\d*:/, '');
/** The id as finstats keeps it, for one made up here. */
export const kept = (id) => (/^[1-9]\d*:/.test(id) ? id : '1:' + id);
/** `fetch`, with nothing taken off what is said: for the one thing `tellJellyfinItsOwnIds` would undo, a pretend Jellyfin
 *  that names somebody with a number and a colon in front on purpose, as only a broken or hostile server would. */
export const asWritten = globalThis.fetch.bind(globalThis);
/** Every id in a text as Jellyfin has it: for whatever is said to the pretend Jellyfin, or compared with what it was asked. */
export const bareIds = (text) => String(text).replace(/(^|[^0-9a-zA-Z])[1-9]\d*:([0-9a-f]{32})(?![0-9a-f])/g, '$1$2');
/**
 * From here on, whatever a check tells the pretend Jellyfin at `jf` (its control endpoints: the sessions it plays, the
 * titles it has, who may see what) names ids as a Jellyfin would have them. The checks read their ids from finstats'
 * database, where they carry the server; a real Jellyfin never says an id that way, so the pretend one must not either,
 * or the suite would be testing finstats against something no server does.
 */
export function tellJellyfinItsOwnIds(jf) {
  const real = asWritten;
  globalThis.fetch = (url, init) => {
    if (!String(url).startsWith(jf)) return real(url, init);
    return real(bareIds(String(url)), init && typeof init.body === 'string' ? { ...init, body: bareIds(init.body) } : init);
  };
}
/**
 * What a stage ends on, as a check: in everything it made finstats ask the pretend Jellyfin at `jf`, nobody and nothing
 * was named by an id with a server in front. finstats keeps `1:<id>` and Jellyfin knows `<id>`; the pretend one answers a
 * good many questions whatever the id says (a person's picture, a theme song, a search), so a kept id sent to it shows
 * only here, in what it was asked. Throws when one was, or when so little was asked by id that silence proves nothing.
 */
export async function jellyfinWasAskedByItsOwnIds(jf, atLeast = 3) {
  const asked = (await (await fetch(`${jf}/qa/requests?since=0`)).json()).requests;
  const wrong = asked.filter((r) => /(^|[^0-9a-zA-Z])[1-9]\d*(:|%3A)[0-9a-f]{32}(?![0-9a-f])/i.test(r));
  const byId = asked.filter((r) => /[\/=,][0-9a-f]{32}([\/?&,]|$)/.test(r));
  if (byId.length < atLeast) throw new Error(`only ${byId.length} of ${asked.length} requests named anything by its id, so this proves nothing`);
  if (wrong.length) throw new Error(`Jellyfin was asked with finstats' own form of an id:\n${[...new Set(wrong)].slice(0, 8).join('\n')}`);
  return `${asked.length} requests, ${byId.length} of them by an id`;
}
/**
 * …and the other half: whatever the stage sent finstats (an id without its server in a path, a body, a file, a claim,
 * a session of the pretend Jellyfin), what was kept is `1:<id>`, in every column finstats itself lists as holding an id
 * (`servers.rs`, ID_COLUMNS, read from the source so a new column is looked at the day it is written). It also catches
 * the suite's own mistakes: a row a check planted in a form finstats never keeps is a state no install can be in.
 */
export function everyIdIsKept(db = process.env.QA_DB, atLeast = 5000) {
  const sql = (q) => execFileSync('sqlite3', ['-readonly', '-cmd', '.timeout 5000', db, q], { encoding: 'utf8' }).trim();
  const src = readFileSync(`${ROOT}/src/servers.rs`, 'utf8');
  const from = src.indexOf('pub const ID_COLUMNS');
  const columns = [...src.slice(from, src.indexOf('];', from)).matchAll(/\("(\w+)", &\[([^\]]+)\]\)/g)].flatMap((m) => m[2].match(/\w+/g).map((c) => [m[1], c]));
  if (columns.length < 40) throw new Error(`only ${columns.length} id columns read from servers.rs: has the list changed shape?`);
  const wrong = [];
  let held = 0;
  for (const [table, column] of columns) {
    const [all, off] = sql(`select count(${column}) || '|' || coalesce(sum(${column} <> '' and ${column} not glob '1:?*'), 0) from "${table}"`).split('|').map(Number);
    held += all;
    if (off) wrong.push(`${table}.${column}: ${off} of ${all}, such as ${sql(`select ${column} from "${table}" where ${column} <> '' and ${column} not glob '1:?*' limit 1`)}`);
  }
  if (held < atLeast) throw new Error(`only ${held} ids looked at`);
  if (wrong.length) throw new Error(wrong.join('\n'));
  return `${columns.length} columns, ${held} ids`;
}
let failed = 0, passed = 0;
let sectionAt = Date.now();
// QA_TIME=1 prints how long each section took, for when one of them is the reason a run is slow.
const section = (name) => {
  const ms = Date.now() - sectionAt; sectionAt = Date.now();
  console.log(`\n${name}${process.env.QA_TIME ? `  \x1b[2m(previous: ${(ms / 1000).toFixed(1)}s)\x1b[0m` : ''}`);
};

// …and with it, how long each check took, since a section is often one slow check and many quick ones.
const took = (t0) => (process.env.QA_TIME ? `  \x1b[2m[${((Date.now() - t0) / 1000).toFixed(1)}s]\x1b[0m` : '');

// QA_ONLY=<pattern> runs only the checks whose name matches it (case aside): one journey while it is being written,
// without the minute of everything else around it. The stage's setup still runs.
const ONLY = process.env.QA_ONLY ? new RegExp(process.env.QA_ONLY, 'i') : null;

export async function check(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  const t0 = Date.now();
  try { const note = await fn(); passed++; console.log(`  \x1b[32m✓\x1b[0m ${name}${note ? `  \x1b[2m${note}\x1b[0m` : ''}${took(t0)}`); }
  catch (e) { failed++; console.log(`  \x1b[31m✗\x1b[0m ${name}${took(t0)}\n      ${String(e && e.message || e).split('\n').join('\n      ')}`); }
}
/** Run named checks several at a time and print them in the order given, once they are all done.
 *  Only for checks that share nothing and write nothing: each is handed its worker's own page. */
export async function checkAll(tasks, workers = 5) {
  if (ONLY) tasks = tasks.filter((t) => ONLY.test(t.name));
  const results = new Array(tasks.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(workers, tasks.length) }, async (_, w) => {
    for (;;) {
      const i = next++;
      if (i >= tasks.length) return;
      try { results[i] = { ok: true, note: await tasks[i].fn(w) }; }
      catch (e) { results[i] = { ok: false, err: String((e && e.message) || e) }; }
    }
  }));
  results.forEach((r, i) => {
    const name = tasks[i].name;
    if (r.ok) { passed++; console.log(`  \x1b[32m✓\x1b[0m ${name}${r.note ? `  \x1b[2m${r.note}\x1b[0m` : ''}`); }
    else { failed++; console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${r.err.split('\n').join('\n      ')}`); }
  });
}

export function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
export function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg || 'not equal'}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`); }
export function hasKeys(obj, keys, where = 'response') { const missing = keys.filter((k) => !(obj && k in obj)); if (missing.length) throw new Error(`${where} is missing ${missing.join(', ')}`); }
export { section };

/** fetch against the instance under test. `as`: 'admin' | 'user' | null. */
export async function call(path, { as = 'admin', method = 'GET', body, headers = {}, origin = true, raw = false } = {}) {
  const token = as === 'admin' ? process.env.ADMIN_TOKEN : as === 'user' ? process.env.USER_TOKEN : null;
  const h = { Accept: 'application/json', ...headers };
  if (token) h.Cookie = `finstats_session=${token}`;
  if (method !== 'GET' && origin) h.Origin = typeof origin === 'string' ? origin : BASE;
  if (body !== undefined && !(body instanceof Uint8Array)) { h['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
  const t0 = performance.now();
  // "fetch failed" alone says nothing: the reason is on `cause` (a reset, a refusal, a timeout), so it goes in the message.
  const res = await fetch(BASE + path, { method, headers: h, body, redirect: 'manual' }).catch((e) => {
    const c = e && e.cause; throw new Error(`${method} ${path.slice(0, 80)}: ${e.message}${c ? ` (${c.code || ''} ${c.message || c})` : ''}`);
  });
  if (raw) return { status: res.status, headers: res.headers, res, ms: performance.now() - t0 };
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, headers: res.headers, json, text, ms: performance.now() - t0 };
}

export async function ok(path, opts) {
  const r = await call(path, opts);
  if (r.status !== 200) throw new Error(`${path} → ${r.status} ${r.text.slice(0, 200)}`);
  return r.json;
}

/** A new API key, made as its owner makes one. Without `permissions`, every one they may give, for everybody's data where
 *  they see everybody: the "Everything" template. `as`/`headers` say who is making it, as for `call`. */
export async function mint(name, { as = 'admin', headers = {}, permissions, people, ...rest } = {}) {
  if (!permissions) {
    const all = (await ok('/api/keys/permissions', { as, headers })).templates.find((x) => x.key === 'everything');
    permissions = all.permissions; people ??= all.people;
  }
  return call('/api/keys', { as, headers, method: 'POST', body: { name, permissions, people: people ?? 'me', ...rest } });
}

/** A request made from a chosen source address (127.0.0.2, …), which `fetch` cannot do.
 *  The sign-in limiter counts per address, so this is how "another address is unaffected" is
 *  provable on one machine, and how the checks avoid locking 127.0.0.1 out of the rest of the run. */
export function from(localAddress, path, { method = 'POST', body, headers = {}, origin = true } = {}) {
  const u = new URL(BASE + path);
  const data = body === undefined ? null : JSON.stringify(body);
  const h = { Accept: 'application/json', ...headers };
  if (origin) h.Origin = typeof origin === 'string' ? origin : BASE;
  if (data !== null) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
  return new Promise((resolve) => {
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, localAddress, headers: h }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not json */ } resolve({ status: res.statusCode, headers: res.headers, json, text }); });
    });
    req.on('error', (e) => resolve({ status: 0, headers: {}, json: null, text: String(e) }));
    if (data !== null) req.write(data);
    req.end();
  });
}

/** The scripts a page loads from `entry` (`/assets/js/main.js`), as this instance serves them, by path: the entry, what it
 *  imports and what that imports. `fetched`: what it fetches only when it comes to it (`import('…')`) too. The UI is
 *  bundled in chunks whose names change with what is in them, so a check asks this and never names one. */
export async function scripts(entry, { fetched = false } = {}) {
  const found = new Map(), todo = [entry];
  while (todo.length) {
    const at = todo.shift();
    if (found.has(at)) continue;
    const r = await fetch(BASE + at, { headers: { 'Accept-Encoding': 'identity' } });
    if (r.status !== 200) throw new Error(`${at} → ${r.status}, which ${[...found.keys()].at(-1) || 'a page'} loads`);
    const text = await r.text();
    found.set(at, text);
    const still = [...text.matchAll(/(?:\bfrom|\bimport)\s*"(\.[^"]+)"/g)], later = fetched ? [...text.matchAll(/\bimport\("(\.[^"]+)"\)/g)] : [];
    for (const [, to] of [...still, ...later]) todo.push(new URL(to, BASE + at).pathname);
  }
  return found;
}
/** The two layouts main.js chooses between, by the address of each one's script. */
export async function layouts() {
  const main = await (await fetch(`${BASE}/assets/js/main.js`)).text();
  const m = /==="simple"\?import\("\.\/([^"]+)"\):import\("\.\/([^"]+)"\)/.exec(main);
  if (!m) throw new Error('main.js does not choose between two layouts the way it did: look at this again');
  return { simple: `/assets/js/${m[1]}`, finstats: `/assets/js/${m[2]}` };
}

export async function waitForTask(id, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const t = (await ok('/api/tasks')).tasks.find((x) => x.id === id);
    if (t && t.state !== 'running' && t.finished_at) return t;
    if (Date.now() > end) throw new Error(`task ${id} did not finish in ${ms} ms`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

export function finish() {
  if (process.env.QA_TIME) console.log(`\n  \x1b[2mlast section: ${((Date.now() - sectionAt) / 1000).toFixed(1)}s\x1b[0m`);
  console.log(`\n  ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
