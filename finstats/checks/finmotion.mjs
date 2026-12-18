// FinMotion, how FinUI moves, in its repository (../finmotion beside finstats, or FINMOTION_DIR): its own QA (the rule
// checker and its tests, which live in finmotion/qa, a private repository of their own and never in FinMotion's) and
// that finstats is built with the commit that is published. No instance.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { check, assert, section, finish, eq } from './lib.mjs';
import { pinned } from './pinned.mjs';
import { ROOT } from './root.mjs';

const QA = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const FINSTATS = ROOT;
const DIR = path.resolve(process.env.FINMOTION_DIR || path.join(FINSTATS, '../finmotion'));
if (!fs.existsSync(path.join(DIR, 'registry.json'))) { console.log(`  no FinMotion checkout at ${DIR} (put it beside finstats, or set FINMOTION_DIR)`); process.exit(1); }
const registry = JSON.parse(fs.readFileSync(path.join(DIR, 'registry.json'), 'utf8'));
const shipped = [...registry.foundation, ...registry.parts.flatMap((p) => p.files), ...(registry.components || []).flatMap((c) => c.files), 'registry.json'];

section('FinMotion repository');
await check('its own QA passes (finmotion/qa/run.sh): the rule checker, the springs, the pace, every part’s plan', async () => {
  const run = path.join(DIR, 'qa/run.sh');
  assert(fs.existsSync(run), `no FinMotion QA at ${run} (clone the QA repository into finmotion/qa)`);
  const r = spawnSync('bash', [run], { encoding: 'utf8', env: { ...process.env, FINMOTION_DIR: DIR } });
  assert(r.status === 0, (r.stdout.split('\n').filter((l) => /✖|✗|not ok|Error/.test(l)).join('\n') || r.stderr).slice(0, 2000));
});
await check('its tests are not in what it publishes: the repository ignores qa/ and has no test/', async () => {
  assert(!fs.existsSync(path.join(DIR, 'test')), `${DIR}/test exists`);
  const r = spawnSync('git', ['-C', DIR, 'check-ignore', '-q', 'qa/run.sh'], { encoding: 'utf8' });
  assert(r.status === 0, 'FinMotion does not ignore qa/');
});

section('FinMotion on FinUI');
// FinMotion finds what it moves by FinUI's own classes and reads FinUI's tokens. A class FinUI renames, or a token it
// drops, is a part that stops moving without a word: no error, and no failing test in either repository.
const FINUI = path.resolve(process.env.FINUI_DIR || path.join(FINSTATS, '../finui'));
const finuiReg = JSON.parse(fs.readFileSync(path.join(FINUI, 'registry.json'), 'utf8'));
const textOf = (root, files) => files.map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
const finui = textOf(FINUI, [...finuiReg.foundation, ...finuiReg.components.flatMap((c) => c.files)]);
const motion = textOf(DIR, shipped.filter((f) => /\.(css|tsx?)$/.test(f)));
const classes = (s, prefix) => new Set([...s.matchAll(new RegExp(`(?<![\\w-])${prefix}[a-z0-9]+(?:-[a-z0-9]+)*(?:__[a-z0-9-]+)?(?:--[a-z0-9-]+)?`, 'g'))].map((m) => m[0]));
// A token is defined where it is declared (`--x:`), registered (`@property --x`) or set from script (`setProperty('--x'`,
// a keyframe's `'--x':`); a name ending in a dash is the head of a template (`--wire-${i}`), not a name.
const defined = (s) => new Set([...s.matchAll(/@property\s+(--[a-z0-9-]*[a-z0-9])|['"](--[a-z0-9-]*[a-z0-9])['"]\s*[:,]|(?<![\w-])(--[a-z0-9-]*[a-z0-9])\s*:/g)].map((m) => m[1] || m[2] || m[3]));
const read = (s) => new Set([...s.matchAll(/var\(\s*(--[a-z0-9-]*[a-z0-9])(?![\w$-])/g)].map((m) => m[1]));
await check('every FinUI class FinMotion moves is one FinUI still draws', async () => {
  const theirs = classes(finui, 'fui-');
  const gone = [...classes(motion, 'fui-')].filter((c) => !theirs.has(c));
  assert(!gone.length, `FinMotion moves classes FinUI does not have: ${gone.join(', ')}`);
});
await check('every token FinMotion reads is FinUI’s or its own', async () => {
  const known = new Set([...defined(finui), ...defined(motion)]);
  const unknown = [...read(motion)].filter((t) => !known.has(t));
  assert(!unknown.length, `read and never defined: ${unknown.join(', ')}`);
});

section('finstats wears it');
await check('finstats is built with this FinMotion: Cargo.lock names the commit checked out here, which is pushed, and nothing is changed on top of it', async () => {
  const { built, here, dirty, pushed, patched } = pinned(FINSTATS, DIR, 'finmotion');
  assert(!fs.existsSync(path.join(FINSTATS, 'web/assets/finmotion')), 'a copy of FinMotion in web/');
  if (patched) return patched;
  eq(built, here, 'the commit finstats is built with and the one in the FinMotion checkout (push FinMotion, then name it in Cargo.toml)');
  eq(dirty, '', 'changes in FinMotion that are not committed');
  assert(pushed, `${here} is not on GitHub: nobody else can build finstats`);
});

finish();
