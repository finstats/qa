// FinMotion's installer, which the site serves:
//   curl -fsSL https://finmotion.finstats.no/install.sh | sh -s -- [--dir <folder>]
// Run here the way it runs there: the site built into a folder, served over HTTP, the script fed to sh, beside a FinUI
// installed the same way, or on its own.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { ROOT } from '../finmotion.mjs';

const DIR = ROOT;
const FINUI = path.resolve(process.env.FINUI_DIR || path.join(DIR, '../finui'));
const read = (f, from = DIR) => fs.readFileSync(path.join(from, f), 'utf8');
const registry = JSON.parse(read('registry.json'));
const shipped = [...registry.foundation, ...registry.parts.flatMap((p) => p.files), ...(registry.components || []).flatMap((c) => c.files)];
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'finmotion-install-'));

let site, server, url;
before(async () => {
  const { build } = await import(path.join(DIR, 'tools/build-site.mjs'));
  site = temp();
  await build(site, { finui: FINUI });
  server = http.createServer((req, res) => {
    const f = path.join(site, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!f.startsWith(site) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.end(fs.readFileSync(f));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

// Fed to sh on stdin, as `curl … | sh -s -- <args>` does. Asynchronous: the server answering its curl is in this process.
function install(cwd, args = [], from = url) {
  const script = fs.readFileSync(path.join(site, 'install.sh'));   // before sh starts: a missing one fails, not hangs
  return new Promise((resolve) => {
    const p = spawn('sh', ['-s', '--', ...args], { cwd, env: { ...process.env, FINMOTION_SITE: from } });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (status) => resolve({ status, stdout, stderr }));
    p.stdin.end(script);
  });
}

test('the site serves the installer, with FinMotion’s files named in it', () => {
  const sh = read('install.sh', site);
  assert.ok(!sh.includes('@FILES@'), 'the list of files is filled in');
  for (const f of [...shipped, 'registry.json', 'LICENSE', 'finmotion.css']) assert.ok(sh.includes(f), `${f} is not in the installer`);
});

test('install.sh copies FinMotion into ./finmotion as it ships, finmotion.css with it', async () => {
  const cwd = temp();
  const r = await install(cwd);
  assert.equal(r.status, 0, r.stderr);
  const out = path.join(cwd, 'finmotion');
  for (const f of [...shipped, 'registry.json', 'LICENSE']) assert.equal(read(f, out), read(f), `${f} is not FinMotion's own`);
  assert.equal(read('finmotion.css', out), read('finmotion/finmotion.css', site));
  assert.match(r.stdout, /FinMotion is in finmotion/);
  assert.ok(r.stdout.includes('"@/components/motion/*": ["./finmotion/components/motion/*"]'), `it says the alias: ${r.stdout}`);
  assert.ok(r.stdout.includes("import './finmotion/finmotion.css';") && r.stdout.includes('<Motion>'), r.stdout);
  for (const f of shipped) assert.match(f, /\.(tsx?|css)$/, 'it is source, and stylesheets');
});

test('beside FinUI: after FinUI’s installer has made ./finui, FinMotion goes into ./finmotion and leaves FinUI alone', async () => {
  const cwd = temp();
  fs.mkdirSync(path.join(cwd, 'finui'));
  fs.writeFileSync(path.join(cwd, 'finui/tokens.css'), ':root {}\n');
  const r = await install(cwd);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read('finui/tokens.css', cwd), ':root {}\n');
  assert.deepEqual(fs.readdirSync(path.join(cwd, 'finui')), ['tokens.css']);
  assert.ok(fs.existsSync(path.join(cwd, 'finmotion/components/motion/motion.tsx')));
});

test('--dir puts it elsewhere; a folder that holds files is refused, and nothing is written', async () => {
  const cwd = temp();
  const there = await install(cwd, ['--dir', 'vendor/motion']);
  assert.equal(there.status, 0);
  assert.ok(there.stdout.includes('./vendor/motion/components/motion/*'), 'the alias names that folder');
  assert.ok(fs.existsSync(path.join(cwd, 'vendor/motion/components/motion/motion.tsx')));
  fs.mkdirSync(path.join(cwd, 'finmotion'));
  fs.writeFileSync(path.join(cwd, 'finmotion/mine.js'), 'mine');
  const r = await install(cwd);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /already holds files/);
  assert.deepEqual(fs.readdirSync(path.join(cwd, 'finmotion')), ['mine.js']);
});

test('a site that cannot be reached leaves nothing behind; --help says how; anything else is refused', async () => {
  const cwd = temp();
  const r = await install(cwd, [], 'http://127.0.0.1:9');
  assert.notEqual(r.status, 0);
  assert.deepEqual(fs.readdirSync(cwd), []);
  const help = await install(cwd, ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /install\.sh \| sh/);
  const bad = await install(cwd, ['--css']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /not an option/);
});
