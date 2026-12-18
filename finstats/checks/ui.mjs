// What the web UI's source is held to beside its types and the unit tests that read it (web.rs: no markup made of a text;
// i18n.rs, finui.rs: its words and colours): the guard of every address first in every entry, and nothing a build makes in
// a commit. Usage: ui.mjs <repo root>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.resolve(process.argv[2]), ui = path.join(root, 'ui');
const bad = [];

/** The code of a file with its comments taken out, line for line. */
const code = (file) => fs.readFileSync(file, 'utf8')
  .replace(/\/\*[^]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

// ---- the guard (lib/guard.ts), which takes `javascript:` out of every address before anything is drawn. A chunk is
// evaluated in the order it is imported, so it has to be the first import of every entry that draws with React; one
// without it may not reach what draws (react-dom/client).
const build = fs.readFileSync(path.join(ui, 'build.mjs'), 'utf8');
const entries = [...build.matchAll(/entryPoints: \{([^}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/(\w+): '([^']+)'/g)].map((e) => e[2]));
if (entries.length < 4) bad.push(`only ${entries.length} entries read from ui/build.mjs: has it changed shape?`);
const esbuild = createRequire(path.join(ui, 'package.json'))('esbuild');
const guarded = [];
for (const entry of entries) {
  const first = /^\s*import\s+(?:[^'"]*from\s*)?['"]([^'"]+)['"]/m.exec(code(path.join(ui, entry)))?.[1];
  if (first && /(^|\/)lib\/guard$/.test(first)) { guarded.push(entry); continue; }
  const { metafile } = await esbuild.build({ absWorkingDir: ui, entryPoints: [entry], bundle: true, write: false, metafile: true, format: 'esm', preserveSymlinks: true,
    logLevel: 'error', outdir: 'out', alias: { react: 'preact/compat', 'react/jsx-runtime': 'preact/jsx-runtime', 'react-dom': 'preact/compat', 'react-dom/client': 'preact/compat/client' } });
  if (Object.keys(metafile.inputs).some((f) => /node_modules\/preact\/compat\/client/.test(f))) bad.push(`ui/${entry} draws with React and does not import lib/guard first (it imports ${first})`);
}
if (guarded.length < 2) bad.push(`the app and the public profile begin with lib/guard, and only these do: ${guarded.join(', ') || 'none'}`);

// ---- what a build makes is made, never committed: a stale bundle in a commit would be what people run.
const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' });
const made = git('ls-files', 'web/assets/js', 'ui/.linked', 'ui/node_modules').trim();
if (made) bad.push(`made by a build, and in git: ${made.split('\n').slice(0, 5).join(', ')}`);
for (const f of ['web/assets/js/main.js', 'web/assets/js/chunks/x-ABCDEFGH.js', 'ui/node_modules/preact/package.json', 'ui/.linked/finui']) {
  try { git('check-ignore', '-q', f); } catch { bad.push(`git does not ignore ${f}`); }
}

console.log(bad.length ? bad.join('\n') : `${guarded.length} of ${entries.length} entries draw`);
process.exit(bad.length ? 1 : 0);
