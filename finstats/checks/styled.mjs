// A class the scripts still use, which the release before styled, is styled still. 2.4.1's first build lost 90 lines of
// app.css to an edit of the rules beside them (permissions, backups, show progress), and every page still "worked".
import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const root = process.argv[2], git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', maxBuffer: 1 << 26 });
const version = /^version = "(.+)"/m.exec(fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8'))[1];
const before = git('tag', '--list', 'v*', '--merged', 'HEAD', '--sort=-v:refname').split('\n').find((t) => t && t !== `v${version}`)
  || git('tag', '--list', 'v*', '--sort=-v:refname').split('\n').find((t) => t && t !== `v${version}`);
const files = (dir, ext) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name), ext) : e.name.endsWith(ext) ? [path.join(dir, e.name)] : []));
const classes = (css) => new Set([...css.replace(/\/\*[^]*?\*\//g, '').matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)].map((m) => m[1]));
const now = classes(files(path.join(root, 'web/assets'), '.css').map((f) => fs.readFileSync(f, 'utf8')).join('\n'));
const was = classes(['web/assets/app.css', 'web/assets/simple.css'].map((f) => git('show', `${before}:${f}`)).join('\n'));
// Every text in the pages' source: a class is written in one, whole or as a part of a template. Comments out first, where
// an apostrophe would open a text that is none.
const code = ['.ts', '.tsx'].flatMap((ext) => files(path.join(root, 'ui/src'), ext)).map((f) => fs.readFileSync(f, 'utf8')
  .replace(/\/\*[^]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')).join('\n');
const used = new Set([...code.matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)].flatMap((m) => m[2].split(/[^\w-]+/)));
if (used.size < 2000) { console.log(`only ${used.size} words read from ui/src: has the UI moved?`); process.exit(1); }
const lost = [...was].filter((c) => !now.has(c) && used.has(c));
console.log(lost.length ? `styled in ${before}, still used, styled no more: ${lost.join(', ')}` : `every class ${before} styled and the scripts use is styled`);
process.exit(lost.length ? 1 : 0);
