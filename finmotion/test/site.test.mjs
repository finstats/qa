// FinMotion's site, which the pages workflow publishes: made of FinUI, as FinUI's own is, with FinMotion on it. Built into a
// folder the way the workflow builds it: the site, FinUI from a checkout beside FinMotion (FINUI_DIR), and FinMotion as it
// ships with finmotion.css joined. Held here: what it lays out, what it carries, and that it is plain files that work from
// any folder. What it does in a browser is in site-browser.test.mjs.
// node --test qa/test/   (FinMotion is the folder above qa/, or FINMOTION_DIR; FinUI is ../finui beside it, or FINUI_DIR)
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT } from '../finmotion.mjs';

const DIR = ROOT;
const FINUI = path.resolve(process.env.FINUI_DIR || path.join(DIR, '../finui'));
const read = (f, from = DIR) => fs.readFileSync(path.join(from, f), 'utf8');
const uncommented = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '');
const registry = JSON.parse(read('registry.json'));
const shipped = [...registry.foundation, ...registry.parts.flatMap((p) => p.files), ...(registry.components || []).flatMap((c) => c.files)];
const finui = JSON.parse(read('registry.json', FINUI));
const siteSource = fs.readdirSync(path.join(DIR, 'site')).filter((f) => /\.tsx?$/.test(f)).map((f) => `site/${f}`);

// ---- the site's own stylesheet: it lays out what FinUI draws, and draws nothing (FinUI's pages-lay-out rule)
const LAYOUT = /^(--[a-z0-9-]+|display|position|top|right|bottom|left|inset(-[a-z-]+)?|z-index|box-sizing|(min-|max-)?(width|height|block-size|inline-size)|aspect-ratio|margin(-[a-z-]+)?|padding(-[a-z-]+)?|gap|row-gap|column-gap|grid(-[a-z-]+)?|flex(-[a-z-]+)?|order|align-[a-z]+|justify-[a-z]+|place-[a-z]+|overflow(-[a-z]+)?|overscroll-behavior(-[a-z]+)?|scrollbar-(width|gutter)|scroll-(margin|padding)(-[a-z-]+)?|visibility|pointer-events|contain|isolation|white-space|text-overflow|word-break|overflow-wrap|text-align|vertical-align|cursor|transform|transform-origin|translate|touch-action|user-select)$/;
const RESET = /^(border(-[a-z-]+)?|background(-color)?|box-shadow|outline)$/;
const NOTHING = /^(0|none|transparent|0 none|none 0)$/;
function declarations(css) {
  const out = [];
  for (const m of uncommented(css).matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim();
    if (selector.startsWith('@')) continue;
    for (const d of m[2].split(';')) {
      const i = d.indexOf(':');
      if (i > 0) out.push({ selector, prop: d.slice(0, i).trim().toLowerCase(), value: d.slice(i + 1).trim() });
    }
  }
  return out;
}
const drawn = (css) => declarations(css).filter(({ prop, value }) => !LAYOUT.test(prop) && !(RESET.test(prop) && NOTHING.test(value)));

test('the rule reads what a page draws, and leaves what only places it', () => {
  assert.deepEqual(drawn('.a { display: grid; gap: 8px; border: 0; } .b { color: var(--text); border-radius: var(--radius); }').map((d) => d.prop), ['color', 'border-radius']);
});

test('site/site.css lays out and draws nothing: every look on the site is a FinUI component', () => {
  assert.deepEqual(drawn(read('site/site.css')).map(({ selector, prop, value }) => `${selector} { ${prop}: ${value} }`), []);
});

test('site/site.css names its own classes site- and no others but FinUI’s and FinMotion’s, as context', () => {
  const classes = [...uncommented(read('site/site.css')).matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]).filter((c) => !/^\d/.test(c));
  assert.ok(classes.some((c) => c.startsWith('site-')), 'it lays out something');
  assert.deepEqual(classes.filter((c) => !/^(site|fui|fm)-/.test(c)), []);
});

test('site/index.html tells Dark Reader to leave it alone, and says it has both themes', () => {
  const html = read('site/index.html');
  assert.ok(html.includes('<meta name="darkreader-lock">'), 'no darkreader-lock');
  assert.ok(html.includes('<meta name="color-scheme" content="light dark">'), 'no color-scheme');
});

const pages = [...read('site/pages.ts').matchAll(/^\s*key: '([a-z-]+)'/gm)].map((m) => m[1]);
const examples = fs.readdirSync(path.join(DIR, 'examples')).map((f) => path.basename(f, '.tsx'));

test('every part and piece FinMotion lists has its page and its example, and the site shows nothing FinMotion does not list', () => {
  // The hooks are one file, and an example each.
  const hooks = [...read('components/motion/hooks.ts').matchAll(/^export function (use\w+)/gm)].map((m) => m[1].replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));
  const names = [...registry.parts, ...registry.components].map((p) => p.name).flatMap((name) => (name === 'hooks' ? hooks : name)).sort();
  assert.deepEqual([...pages].sort(), names);
  assert.deepEqual([...examples].sort(), names);
});

test('an example is what a newcomer pastes: one component with a telling name, 10 to 45 lines, imported by the alias', () => {
  for (const name of examples) {
    const source = read(`examples/${name}.tsx`);
    const exported = [...source.matchAll(/^export (?:function|const) (\w+)/gm)].map((m) => m[1]);
    assert.equal(exported.length, 1, `${name} exports ${exported}`);
    assert.match(exported[0], /^[A-Z]/, name);
    const length = source.trim().split('\n').length;
    assert.ok(length >= 10 && length <= 45, `${name}: ${length} lines`);
    for (const [, from] of source.matchAll(/from '([^']+)'/g)) assert.match(from, /^(react|@\/components\/(ui|motion)\/[a-z-]+)$/, name);
    for (const line of source.split('\n')) assert.ok(line.length <= 140, `${name}: ${line}`);
  }
});

test('every class that opts in is in an example, as the site says of it', () => {
  const marks = read('site/pages.ts').match(/mark: '([^']+)'/g).flatMap((m) => m.match(/fm-[a-z]+/g));
  const shown = examples.map((name) => read(`examples/${name}.tsx`)).join('\n');
  const opts = [...new Set(fs.readdirSync(path.join(DIR, 'parts')).filter((f) => f.endsWith('.ts')).flatMap((f) => [...read(`parts/${f}`).matchAll(/(?:classList\.contains\('|[a-z]\.)(fm-[a-z]+)\b(?!_)/g)].map((m) => m[1])))];
  assert.ok(opts.length >= 6, opts.join());
  for (const mark of opts) {
    assert.ok(marks.includes(mark), `${mark} has no page that names it`);
    assert.ok(shown.includes(mark), `${mark} is in no example`);
  }
});

test('the example gives FinUI’s poster an address FinUI takes: a blob: one is left out, and nothing would develop', () => {
  assert.doesNotMatch(read('examples/poster.tsx'), /createObjectURL|blob:/);
});

test('what is said of FinMotion says what it does, never how many parts or components it has', () => {
  for (const f of ['README.md', 'CLAUDE.md', 'site/index.html', ...siteSource]) {
    assert.doesNotMatch(read(f), /(EXAMPLES|PAGES|PARTS)\.length|\b(\d+|two|three|four|five|six|seven|eight|nine|ten|\w+teen|twenty)\s+(of FinUI[’']s\s+)?(components|parts)\b/i, f);
  }
});

test('nothing said of FinMotion claims every FinUI component: a part moves one, and a phone’s sheets stay FinUI’s', () => {
  for (const f of ['README.md', 'CLAUDE.md', 'parts/index.ts', 'components/motion/motion.tsx', 'site/index.html', ...siteSource]) assert.doesNotMatch(read(f).replace(/\s+(\/\/ )?/g, ' '), /every (FinUI )?component/i, f);
});

test('the site says of a sheet let go what its rule does', () => {
  assert.doesNotMatch(read('site/pages.ts'), /a third of the way/);
  assert.match(read('site/pages.ts'), /let go past half its height or flicked/);
});

// ---- the site as the workflow builds it
let out;
before(async () => {
  assert.ok(fs.existsSync(path.join(FINUI, 'registry.json')), `no FinUI checkout at ${FINUI} (put it beside FinMotion, or set FINUI_DIR)`);
  const { build } = await import(path.join(DIR, 'tools/build-site.mjs'));
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'finmotion-site-'));
  await build(out, { finui: FINUI });
});

test('it carries FinMotion as it ships, every file the same, and finmotion.css: its stylesheets joined in the registry’s order', async () => {
  for (const f of [...shipped, 'registry.json', 'LICENSE']) assert.equal(read(f, path.join(out, 'finmotion')), read(f), `finmotion/${f}`);
  const css = read('finmotion/finmotion.css', out);
  const sheets = shipped.filter((f) => f.endsWith('.css'));
  assert.equal(sheets[0], 'lib/springs.css', 'the springs come first');
  let at = -1;
  for (const f of sheets) {
    const i = css.indexOf(read(f));
    assert.ok(i > at, `${f} is in finmotion.css, after the one before it`);
    at = i;
  }
});

test('it carries FinUI’s stylesheets from its checkout, joined in the order of its registry, and the fonts they name', () => {
  const css = read('finui/finui.css', out);
  let at = -1;
  for (const f of [...finui.foundation, ...finui.components.flatMap((c) => c.files)].filter((x) => x.endsWith('.css'))) {
    const i = css.indexOf(read(f, FINUI).trimEnd());
    assert.ok(i > at, `${f} is in finui.css, after the one before it`);
    at = i;
  }
  const fonts = [...css.matchAll(/url\(["']?fonts\/([^"')]+)/g)].map((m) => m[1]);
  assert.ok(fonts.length, 'finui.css names its fonts beside it');
  for (const f of fonts) assert.ok(fs.existsSync(path.join(out, 'finui/fonts', f)), `finui/fonts/${f}`);
});

test('it is plain files: every address in the page is relative, there, and by a name that changes with what is in it', () => {
  const html = read('index.html', out);
  const addresses = [...html.matchAll(/(?:href|src)="([^"#]+)"/g)].map((m) => m[1]);
  assert.ok(addresses.length >= 5);
  for (const address of addresses) {
    assert.doesNotMatch(address, /^(\/|[a-z]+:)/, address);
    assert.ok(fs.existsSync(path.join(out, address.split('?')[0])), address);
    if (/\.(js|css)/.test(address)) assert.match(address, /-[A-Z0-9]{8}\.(js|css)$|\?v=[0-9a-f]{10}$/, address);
  }
  // Every stylesheet of the page, in the order it is worn: FinUI, FinMotion, the site's layout.
  assert.deepEqual([...html.matchAll(/stylesheet" href="([a-z]+)/g)].map((m) => m[1]), ['finui', 'finmotion', 'assets']);
});

test('the script is one bundle: nothing more to import, Preact in React’s place, and it parses', () => {
  const [main] = fs.readdirSync(path.join(out, 'assets')).filter((f) => f.endsWith('.js'));
  const js = read(`assets/${main}`, out);
  const script = new vm.SourceTextModule(js, { identifier: main });
  assert.deepEqual(script.moduleRequests, [], 'no import is left');
  assert.ok(js.length < 400_000, `${Math.round(js.length / 1000)} kB`);
  assert.doesNotMatch(js, /react-dom@|__CLIENT_INTERNALS_DO_NOT_USE/, 'React itself is not in it');
});

test('it leaves FinMotion’s QA, and its sources beside what ships, out', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.relative(out, path.join(d, e.name))]));
  assert.deepEqual(walk(out).filter((f) => /(^|\/)(qa|test|examples|node_modules)\/|\.test\.|^(site|assets)\/.*\.tsx?$/.test(f)), []);
});

// The pages carry other people's code in their bundles, and its licence asks to come along. It is read from what was bundled,
// so a package that joins or is updated brings its own.
test('whoever wrote what the pages are bundled with is named beside them, with their licence', async () => {
  const notice = fs.readFileSync(path.join(out, 'third-party.txt'), 'utf8');
  const { version } = JSON.parse(read('node_modules/preact/package.json'));
  assert.match(notice, new RegExp(`^preact ${version.replaceAll('.', '\\.')}, MIT, https://github.com/preactjs/preact$`, 'm'));
  assert.ok(notice.includes(read('node_modules/preact/LICENSE').trim()), 'the licence itself');
  const scripts = fs.readdirSync(path.join(out, 'assets')).filter((f) => f.endsWith('.js'));
  for (const f of scripts) assert.match(fs.readFileSync(path.join(out, 'assets', f), 'utf8'), /^\/\*! .*third-party\.txt/, `${f} says where it is`);
});
