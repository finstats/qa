// FinUI's rules, kept in its QA (never in FinUI itself): the registry says what the files do, nothing imports from outside
// FinUI but React, every colour is a token, every class belongs to its component, every component has its page and its
// example, the code is written as React 19 writes it, no em-dash anywhere, and TypeScript has nothing to say.
// node qa/check.mjs: exit 1 when a rule is broken, saying each one and where.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './finui.mjs';

const root = ROOT;
const { registryOf, written } = await import(path.join(root, 'tools/build-registry.mjs'));

const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const exists = (f) => fs.existsSync(path.join(root, f));
/** A file without its comments, every line where it was. */
const code = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, '')).replace(/^\s*\/\/.*$/gm, '');
const walk = (dir) => fs.readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
const problems = [];
const fail = (m) => problems.push(m);
/** Says of each line of `f` that `pattern` finds what is wrong with it. */
const lines = (f, pattern, what) => code(f).split('\n').forEach((line, n) => { if (pattern.test(line)) fail(`${f}:${n + 1}: ${what}: ${line.trim().slice(0, 100)}`); });

const reg = JSON.parse(read('registry.json'));
const library = [...walk('components/ui'), ...walk('lib')];
const shown = ['gallery', 'examples', 'blocks', 'site'].flatMap(walk);
const source = [...library, ...shown, 'create/preset.ts'].filter((f) => /\.tsx?$/.test(f));

// ---- the registry
if (reg.name !== 'finui' || reg.prefix !== 'fui-') fail('registry.json: name must be finui and prefix fui-');
if (reg.license !== 'GPL-3.0-only') fail('registry.json: the licence is GPL-3.0-only');
if (read('registry.json') !== written(registryOf(reg))) fail('registry.json is not what the files say: node tools/build-registry.mjs');
const listed = new Set([...reg.foundation, ...reg.components.flatMap((c) => c.files)]);
for (const f of listed) if (!exists(f)) fail(`listed but not there: ${f}`);
for (const f of library) if (!listed.has(f)) fail(`in FinUI but of no component in registry.json: ${f}`);
for (const c of reg.components) {
  if (!['primitive', 'pattern', 'chart'].includes(c.category)) fail(`${c.name}: ${c.category} is no category`);
  if (!c.files.includes(`components/ui/${c.name}.tsx`)) fail(`${c.name} has no components/ui/${c.name}.tsx`);
}

// ---- every component has a page in the gallery and one example to copy, and nothing else has
for (const c of reg.components) for (const dir of ['gallery', 'examples']) if (!exists(`${dir}/${c.name}.tsx`)) fail(`${c.name} has no ${dir}/${c.name}.tsx`);
const names = new Set(reg.components.map((c) => c.name));
for (const f of [...walk('gallery'), ...walk('examples')]) if (f !== 'gallery/meta.ts' && !names.has(path.basename(f, '.tsx'))) fail(`${f} is of no component`);
for (const f of walk('gallery').filter((x) => x.endsWith('.tsx'))) if (!read(f).includes(`  name: '${path.basename(f, '.tsx')}',`)) fail(`${f}: its meta names another component`);
for (const f of walk('examples')) {
  const exported = [...read(f).matchAll(/^export (?:default )?(?:async )?(\w+) (\w+)/gm)];
  if (exported.length !== 1 || exported[0][1] !== 'function' || !/^[A-Z]/.test(exported[0][2])) fail(`${f} exports ${exported.map((m) => m[2]).join(', ') || 'nothing'}: an example is one component`);
  for (const [, from] of read(f).matchAll(/ from '([^']+)'/g)) if (from !== 'react' && !from.startsWith('@/components/ui/')) fail(`${f} imports ${from}: an example uses React and FinUI's components, as somebody who pastes it can`);
}

// ---- imports: the library only its own files, by relative paths, so that a copied folder works anywhere
for (const f of source) {
  const own = library.includes(f);
  for (const [, from] of code(f).matchAll(/^(?:(?:import|export)\s[^;'"]*?\sfrom\s|import\s)['"]([^'"]+)['"];?/gm)) {
    if (/^react(-dom(\/client)?)?$/.test(from)) continue;
    if (f === 'site/preact.ts' && from === 'preact') continue;
    if (!own && /\?source$|^finui:components$/.test(from)) continue;
    if (own ? !from.startsWith('.') : !/^(\.|@\/)/.test(from)) { fail(`${f} imports ${from}`); continue; }
    const target = path.relative(root, from.startsWith('@/') ? path.join(root, from.slice(2)) : path.resolve(root, path.dirname(f), from)).split(path.sep).join('/');
    const file = [target, `${target}.ts`, `${target}.tsx`, `${target}/index.ts`].find((t) => exists(t) && fs.statSync(path.join(root, t)).isFile());
    if (!file) fail(`${f} imports ${from}, which is not there`);
    else if (own && !library.includes(file)) fail(`${f} imports ${from}: the library uses nothing outside itself`);
    else if (own && /\.tsx?$/.test(from)) fail(`${f} imports ${from}: without the extension`);
  }
}

// ---- how it is written
for (const f of source) {
  lines(f, /\bforwardRef\b/, 'ref is an ordinary prop');
  lines(f, /\bspellCheck=\{false\}/, 'Preact drops a false spellCheck: write spellCheck="false"');
  if (f !== 'gallery/meta.ts') lines(f, /(:|<|\bas) ?any\b(?=\s*([;,)>=\]|}]|$))/, 'any');
}

// ---- colours live in tokens.css alone; create/preset.ts writes tokens' values, as tokens.css does
for (const f of [...library, ...shown, 'base.css'].filter((x) => /\.(css|tsx?)$/.test(x))) lines(f, /(^|[\s:'"(])#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?|light-dark)\(/, 'a colour that is not a token');

// ---- a class is styled by its own component, or as context by one it requires; a token read is a token there is
const tokens = new Set([...code('tokens.css').matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
for (const c of reg.components) {
  for (const f of c.files.filter((x) => x.endsWith('.css'))) {
    for (const [, name] of code(f).matchAll(/\.(fui-[A-Za-z0-9_-]+)/g)) {
      const owner = name.replace(/^fui-/, '').split(/--|__/)[0];
      if (owner !== c.name && !c.requires.includes(owner)) fail(`${f} styles .${name}, and there is no component ${owner}`);
    }
  }
  for (const t of c.tokens) if (!tokens.has(t)) fail(`${c.name} reads ${t}, which tokens.css does not define`);
}

// ---- no em-dash anywhere, not as an escape either (the licences are other people's words)
const tracked = spawnSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' }).stdout.split('\n');
for (const f of tracked.filter((x) => x && exists(x) && !/\.woff2$|LICENSE/.test(x))) read(f).split('\n').forEach((line, n) => { if (/\u2014|&mdash;|\\u2014/.test(line)) fail(`${f}:${n + 1}: an em-dash`); });

// ---- TypeScript
const tsc = spawnSync(path.join(root, 'node_modules/.bin/tsc'), ['--noEmit', '-p', root], { encoding: 'utf8' });
if (tsc.error) fail(`tsc did not run (npm ci in ${root}): ${tsc.error.message}`);
else if (tsc.status) fail(`tsc --noEmit:\n${tsc.stdout.trim()}`);

if (problems.length) { console.error(problems.map((p) => '✗ ' + p).join('\n')); process.exit(1); }
console.log(`✓ ${reg.components.length} components, ${listed.size} files: the rules hold`);
