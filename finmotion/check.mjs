// FinMotion's rule checker, kept in its QA (never in FinMotion itself): the registry matches the files, nothing imports from
// outside FinMotion but React, every colour is one of FinUI's tokens, every class FinMotion styles is FinUI's (fui-) or its
// own (fm-), a part leaves what React drew to React, no em-dash anywhere, and everything type-checks.
// `node qa/check.mjs`: exit 1 when a rule is broken, saying which and where.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './finmotion.mjs';

const root = ROOT;
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const uncommented = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '');
const code = (t) => uncommented(t).split('\n').map((l) => l.replace(/(^|\s)\/\/ .*$/, '')).join('\n');
const problems = [];
const fail = (m) => problems.push(m);
function walk(dir) {
  if (!fs.existsSync(path.join(root, dir))) return [];
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
}
const lines = (f, text, broken, what) => text.split('\n').forEach((line, n) => {
  if (broken(line)) fail(`${f}:${n + 1}: ${what}: ${line.trim().slice(0, 100)}`);
});

// ---- the registry and the files
const reg = JSON.parse(read('registry.json'));
if (reg.name !== 'finmotion' || reg.prefix !== 'fm-' || reg.on !== 'finui') fail('registry.json: name finmotion, prefix fm-, on finui');
if (reg.license !== 'GPL-3.0-only') fail('registry.json: the licence is GPL-3.0-only');
const listed = [...reg.foundation, ...reg.parts.flatMap((p) => p.files), ...reg.components.flatMap((c) => c.files)];
const onDisk = ['lib', 'parts', 'components'].flatMap(walk);
for (const f of listed) if (!fs.existsSync(path.join(root, f))) fail(`listed but not there: ${f}`);
for (const f of onDisk) if (!listed.includes(f)) fail(`in FinMotion but not in registry.json: ${f}`);
for (const f of listed) if (listed.indexOf(f) !== listed.lastIndexOf(f)) fail(`listed twice: ${f}`);
const source = onDisk.filter((f) => /\.tsx?$/.test(f));
const sheets = onDisk.filter((f) => f.endsWith('.css'));
for (const f of onDisk) if (!/\.(tsx?|css)$/.test(f)) fail(`${f}: FinMotion is TypeScript and CSS`);

// ---- what it imports: itself, by a path that works wherever the folder is copied, and React in its React pieces
for (const f of source) {
  for (const [, from] of code(read(f)).matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)) {
    if (f.startsWith('components/') && from === 'react') continue;
    if (!from.startsWith('.')) { fail(`${f} imports ${from}: only components/ imports React, and nothing imports anything else`); continue; }
    const at = path.resolve(root, path.dirname(f), from);
    if (!at.startsWith(root + path.sep)) fail(`${f} imports ${from}: FinMotion imports nothing from outside FinMotion`);
    else if (!['', '.ts', '.tsx', '/index.ts'].some((end) => end && fs.existsSync(at + end))) fail(`${f} imports ${from}, which is not there`);
  }
}

// ---- what it says of looks: FinUI's tokens, FinUI's classes and its own
const COLOUR = (line) => /(^|[\s:'"(])#[0-9a-fA-F]{3,8}\b/.test(line) || /\b(rgba?|hsla?|light-dark)\(/.test(line);
for (const f of onDisk) lines(f, f.endsWith('.css') ? uncommented(read(f)) : code(read(f)), COLOUR, 'a colour that is not one of FinUI’s tokens');
for (const f of sheets) {
  for (const [, name] of uncommented(read(f)).matchAll(/\.(-?[A-Za-z_][\w-]*)/g)) {
    if (!/^(fui|fm)-/.test(name)) fail(`${f} styles .${name}: FinMotion styles FinUI's classes (fui-) and its own (fm-) only`);
  }
}

// ---- React owns its nodes: nothing here writes markup or a text, or puts a class on anything but a copy of its own
const OWNED = /\.(innerHTML|outerHTML|textContent|innerText|nodeValue|className)\s*=[^=]|\.(replaceChildren|replaceWith|insertAdjacentHTML|removeChild|insertBefore)\(|dangerouslySetInnerHTML/;
const ITS_OWN = /^\s*(el|col|digits|drawn)\.className = /;
for (const f of source) {
  lines(f, code(read(f)), (line) => OWNED.test(line) && !ITS_OWN.test(line), 'what React drew is React’s');
  lines(f, code(read(f)), (line) => /\.classList\.(add|remove|toggle|replace)\(/.test(line) && !/ghost\.classList/.test(line), 'a class on what React drew is gone at its next className');
}

// ---- words: no em-dash (its escape included), in anything of the repository
const text = [...onDisk, ...['site', 'examples', 'tools', 'rust', '.github'].flatMap(walk), ...fs.readdirSync(root).filter((f) => /\.(md|json|toml|yml)$/.test(f) && f !== 'package-lock.json')];
for (const f of text.filter((x) => !x.endsWith('.svg'))) lines(f, read(f), (line) => /\u2014|\\u2014|&mdash;/.test(line), 'an em-dash');

// ---- types, strictly: FinMotion's own, its examples' and its site's (FinUI's are FinUI's to check)
const tsc = path.join(root, 'node_modules/.bin/tsc');
if (!fs.existsSync(tsc)) fail('no node_modules: npm ci first');
else {
  const { stdout, status } = spawnSync(tsc, ['--noEmit', '--pretty', 'false'], { cwd: root, encoding: 'utf8' });
  const ours = stdout.split('\n').filter((l) => /^[^\s].*error TS/.test(l) && !l.startsWith('../'));
  ours.forEach((l) => fail(l));
  if (status && !ours.length && !/^\.\.\//m.test(stdout)) fail(`tsc: ${stdout.trim()}`);
}

if (problems.length) {
  for (const p of problems) console.log(`✗ ${p}`);
  process.exit(1);
}
console.log(`✓ ${reg.parts.length} parts, ${onDisk.length} files: the registry holds`);
