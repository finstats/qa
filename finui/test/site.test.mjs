// The site the pages workflow publishes, and the installer on it:
//   curl -fsSL https://finui.finstats.no/install.sh | sh -s -- <code>
// Run here the way it runs there: the site built into a folder, served over HTTP, the script fed to sh.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
const { build } = await from('tools/build-site.mjs');
const { decode, encode, tokens, faces, stylesheet } = await from('create/preset.ts');
import { load } from './files.mjs';
import { ROOT, from, installed } from '../finui.mjs';

const root = ROOT;
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const presets = JSON.parse(read('create/presets.json'));
const registry = JSON.parse(read('registry.json'));
const library = [...registry.foundation, ...registry.components.flatMap((c) => c.files)];
// The fonts every install brings: base.css' own. A preset's come only when it names them.
const fonts = [...new Set([...read('base.css').matchAll(/fonts\/([A-Za-z0-9._-]+)/g)].map((m) => m[1]))];
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'finui-'));
const n = presets.axes.length;

/** What a run of :root blocks leaves each token at: the last value wins, as the cascade does. */
function cascade(css) {
  const out = new Map();
  for (const block of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/:root\s*\{([^}]*)\}/g)) {
    for (const m of block[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out.set(m[1], m[2].trim());
  }
  return out;
}
/** Every option on its own, and a fixed spread of several at once (each axis turns at its own pace). */
const choices = () => [
  ...presets.axes.flatMap((a, i) => a.options.slice(1).map((_, o) => Object.assign(Array(n).fill(0), { [i]: o + 1 }))),
  ...Array.from({ length: 40 }, (_, k) => presets.axes.map((a, i) => (k * (i + 3) + i) % a.options.length)),
  presets.axes.map((a) => a.options.length - 1),
];

let site, server, url;
before(async () => {
  site = temp();
  await build(site);
  server = http.createServer((req, res) => {
    const f = path.join(site, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!f.startsWith(site) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.end(fs.readFileSync(f));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
// Fed to sh on stdin, as `curl … | sh -s -- <args>` does. Asynchronous: the server answering its curl is in this process.
function install(cwd, args, from = url) {
  return new Promise((resolve) => {
    const p = spawn('sh', ['-s', '--', ...args], { cwd, env: { ...process.env, FINUI_SITE: from } });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (status) => resolve({ status, stdout, stderr }));
    p.stdin.end(fs.readFileSync(path.join(site, 'install.sh')));
  });
}

test('the site holds the pages, the library, finui.css and the installer', async () => {
  for (const f of ['index.html', 'create/index.html', 'create/presets.json', 'registry.json', 'LICENSE', 'install.sh', ...library, ...fonts.map((x) => `fonts/${x}`)]) {
    assert.ok(fs.existsSync(path.join(site, f)), `${f} is not on the site`);
  }
  assert.equal(fs.readFileSync(path.join(site, 'finui.css'), 'utf8'), await stylesheet(registry, async (f) => read(f)));
  for (const f of ['qa', 'tools', '.github', 'package.json', 'node_modules', 'site', 'gallery']) assert.ok(!fs.existsSync(path.join(site, f)), `${f} is published`);
});

test('a page names only files that are there, by addresses relative to itself, so the site may lie under any path', () => {
  for (const page of ['index.html', 'create/index.html']) {
    const html = fs.readFileSync(path.join(site, page), 'utf8');
    const named = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(named.some((f) => /assets\/main-\w+\.js$/.test(f)) && named.some((f) => /finui\.css\?v=\w+$/.test(f)), `${page}: ${named}`);
    for (const f of named) {
      assert.doesNotMatch(f, /^(\/|[a-z]+:)/, `${page} names ${f}, which is not relative`);
      assert.ok(fs.existsSync(path.join(site, path.dirname(page), f.replace(/\?.*/, ''))), `${page} names ${f}, which is not there`);
    }
    assert.doesNotMatch(html, /\.tsx|<!--/, `${page} is the template`);
  }
});

test('a bundle’s name changes with what is in it, an earlier build’s is gone, and it carries no library but Preact', async () => {
  const assets = () => fs.readdirSync(path.join(site, 'assets')).sort();
  const before = assets();
  fs.writeFileSync(path.join(site, 'assets/main-OLDONE.js'), '');
  await build(site);
  assert.deepEqual(assets(), before, 'the same source, the same names');
  for (const f of before) assert.match(f, /-[A-Z0-9]{8}\.(js|css)$/, f);
  const code = before.filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(site, 'assets', f), 'utf8')).join('\n');
  assert.ok(!code.includes('react.dev/errors'), 'React itself is not in it');
  assert.ok(code.length < 1_000_000, `${code.length} characters of script`);
});

test('the site serves every icon as a file, still at icons/<name>.svg and moving at icons/animated/<name>.svg', async () => {
  const { iconNames } = await load('lib/icons.ts');
  for (const name of iconNames()) for (const f of [`icons/${name}.svg`, `icons/animated/${name}.svg`]) assert.ok(fs.existsSync(path.join(site, f)), `${f} is not on the site`);
});

test('every option has a file of its own tokens, the defaults none, and in axis order they cascade to the preset', () => {
  presets.axes.forEach((a, i) => {
    assert.ok(!fs.existsSync(path.join(site, `p/${i}/0.css`)), `${a.key}'s default sets nothing`);
    a.options.slice(1).forEach((_, o) => assert.ok(fs.existsSync(path.join(site, `p/${i}/${o + 1}.css`)), `p/${i}/${o + 1}.css`));
  });
  for (const c of choices()) {
    const css = c.map((o, i) => (o ? fs.readFileSync(path.join(site, `p/${i}/${o}.css`), 'utf8') : '')).join('');
    assert.deepEqual(cascade(css), new Map(tokens(presets, c)), `${encode(c)}: the files and the preset disagree`);
  }
});

test('install.sh copies FinUI into ./finui, the preset’s tokens after tokens.css’ own', async () => {
  const cwd = temp();
  const code = encode(Object.assign(Array(n).fill(0), { 1: 2, 3: 1, 7: 1 }));
  const r = await install(cwd, [code]);
  assert.equal(r.status, 0, r.stderr);
  const out = path.join(cwd, 'finui');
  for (const f of [...library, 'registry.json', 'LICENSE', ...fonts.map((x) => `fonts/${x}`)]) assert.ok(fs.existsSync(path.join(out, f)), `${f} was not copied`);
  assert.ok(fs.existsSync(path.join(out, 'components/ui/button.tsx')) && fs.existsSync(path.join(out, 'lib/cn.ts')), 'the components are their source');
  for (const f of library.filter((x) => x !== 'tokens.css')) assert.equal(fs.readFileSync(path.join(out, f), 'utf8'), read(f), `${f} is not FinUI's own`);
  const mine = fs.readFileSync(path.join(out, 'tokens.css'), 'utf8');
  assert.ok(mine.startsWith(read('tokens.css')), 'tokens.css first, as it ships');
  assert.match(mine, new RegExp(`/\\* FinUI preset ${code}`));
  assert.deepEqual(cascade(mine.slice(read('tokens.css').length)), new Map(tokens(presets, decode(presets, code))));
  const joined = fs.readFileSync(path.join(out, 'finui.css'), 'utf8');
  assert.ok(joined.startsWith(fs.readFileSync(path.join(site, 'finui.css'), 'utf8')), 'one stylesheet to import, as published');
  for (const [token, value] of tokens(presets, decode(presets, code))) assert.equal(cascade(joined).get(token), value, `${token} in finui.css`);
  assert.match(r.stdout, /FinUI is in finui, with preset/);
  assert.match(r.stdout, /"paths": \{ "@\/components\/ui\/\*": \["\.\/finui\/components\/ui\/\*"\] \}/, 'how the components are found');
  assert.match(r.stdout, /import '\.\/finui\/finui\.css';/, 'and the stylesheet');
});

test('without a code, FinUI as it ships', async () => {
  const cwd = temp();
  assert.equal((await install(cwd, [])).status, 0);
  assert.equal(fs.readFileSync(path.join(cwd, 'finui/tokens.css'), 'utf8'), read('tokens.css'));
});

test('--css writes one stylesheet with the fonts beside it, into the folder asked for', async () => {
  const cwd = temp();
  const r = await install(cwd, ['0101', '--css', '--dir', 'public/ui']);
  assert.equal(r.status, 0, r.stderr);
  const css = fs.readFileSync(path.join(cwd, 'public/ui/finui.css'), 'utf8');
  assert.ok(css.startsWith(fs.readFileSync(path.join(site, 'finui.css'), 'utf8')), 'finui.css as published, then the preset');
  assert.deepEqual(new Map([...cascade(css)].filter(([t]) => tokens(presets, decode(presets, '0101')).some(([x]) => x === t))), new Map(tokens(presets, decode(presets, '0101'))));
  for (const f of fonts) assert.ok(fs.existsSync(path.join(cwd, 'public/ui/fonts', f)), `fonts/${f}`);
  assert.ok(!fs.existsSync(path.join(cwd, 'public/ui/components')), 'one stylesheet, not the source');
});

test('a code that names no preset is refused, and nothing is written', async () => {
  for (const bad of ['zz', '0Z', '0'.repeat(n + 1), '0-1']) {
    const cwd = temp();
    const r = await install(cwd, [bad]);
    assert.equal(r.status, 1, bad);
    assert.match(r.stderr, /names no preset/, bad);
    assert.deepEqual(fs.readdirSync(cwd), [], bad);
  }
});

test('a folder that already holds files is left alone', async () => {
  const cwd = temp();
  fs.mkdirSync(path.join(cwd, 'finui'));
  fs.writeFileSync(path.join(cwd, 'finui/tokens.css'), 'mine');
  const r = await install(cwd, ['01']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /already/);
  assert.equal(fs.readFileSync(path.join(cwd, 'finui/tokens.css'), 'utf8'), 'mine');
});

test('a failed download leaves nothing behind', async () => {
  const cwd = temp();
  const r = await install(cwd, ['01'], `${url}/nowhere`);
  assert.equal(r.status, 1);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('help says how', async () => {
  const r = await install(temp(), ['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /curl -fsSL https:\/\/finui\.finstats\.no\/install\.sh \| sh -s -- <code>/);
});

const fontAt = (key) => presets.axes.findIndex((a) => a.key === key);
const fontOption = (key, k) => presets.axes[fontAt(key)].options.findIndex((o) => o.key === k);

test('an option file carries what its option needs: a font its faces, nothing else any', () => {
  presets.axes.forEach((a, i) => a.options.forEach((o, k) => {
    if (!k) return;
    const css = fs.readFileSync(path.join(site, `p/${i}/${k}.css`), 'utf8');
    const want = faces(presets, Object.assign(Array(n).fill(0), { [i]: k }));
    if (want) assert.ok(css.includes(want), `p/${i}/${k}.css (${a.key} ${o.key}) lacks its faces`);
    else assert.ok(!css.includes('@font-face'), `p/${i}/${k}.css (${a.key} ${o.key}) has faces it does not need`);
  }));
});

test('install.sh brings the fonts a preset names, with their licences, and no other', async () => {
  const cwd = temp();
  const c = Object.assign(Array(n).fill(0), { [fontAt('font')]: fontOption('font', 'manrope'), [fontAt('heading')]: fontOption('heading', 'lora'), [fontAt('mono')]: fontOption('mono', 'fira-code') });
  const r = await install(cwd, [encode(c)]);
  assert.equal(r.status, 0, r.stderr);
  const got = new Set(fs.readdirSync(path.join(cwd, 'finui/fonts')));
  for (const k of ['manrope', 'lora', 'fira-code']) {
    for (const f of fs.readdirSync(path.join(root, 'fonts')).filter((x) => x.startsWith(`${k}-`))) assert.ok(got.has(f), `fonts/${f}`);
  }
  for (const l of ['LICENSE-Manrope.txt', 'LICENSE-Lora.txt', 'LICENSE-FiraCode.txt', 'LICENSE-Inter.txt', 'LICENSE-JetBrainsMono.txt']) assert.ok(got.has(l), l);
  assert.ok(![...got].some((f) => f.startsWith('fraunces') || f.startsWith('geist')), `fonts nobody chose: ${[...got].join(', ')}`);
  const mine = fs.readFileSync(path.join(cwd, 'finui/tokens.css'), 'utf8');
  assert.ok(mine.includes('url("fonts/manrope-latin-wght-normal.woff2")'), 'the faces are in tokens.css, beside the fonts');
  const one = temp();
  assert.equal((await install(one, [encode(c), '--css'])).status, 0);
  assert.ok(fs.readdirSync(path.join(one, 'finui/fonts')).includes('lora-latin-wght-normal.woff2'), 'and with --css');
});

test('what it copied works in a React project as its last words say: type-checked and bundled with React', async () => {
  const cwd = temp();
  const r = await install(cwd, ['--dir', 'src/finui']);
  assert.equal(r.status, 0, r.stderr);
  const paths = JSON.parse(/"paths": (\{.*\})/.exec(r.stdout)[1]), css = /import '(.*)';/.exec(r.stdout)[1];
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(cwd, 'node_modules'));
  fs.writeFileSync(path.join(cwd, 'tsconfig.json'), JSON.stringify({ include: ['app'], compilerOptions: { paths,
    target: 'ES2023', lib: ['ES2024', 'DOM', 'DOM.Iterable'], module: 'ESNext', moduleResolution: 'bundler', jsx: 'react-jsx', strict: true, skipLibCheck: true, noEmit: true, types: ['react', 'react-dom'] } }));
  // Every example, as somebody pastes it.
  fs.mkdirSync(path.join(cwd, 'app'));
  for (const c of registry.components) fs.copyFileSync(path.join(root, `examples/${c.name}.tsx`), path.join(cwd, `app/${c.name}.tsx`));
  fs.writeFileSync(path.join(cwd, 'app.tsx'), `import '${css}';\n${registry.components.map((c, i) => `export * as e${i} from './app/${c.name}';`).join('\n')}\n`);
  const tsc = spawnSync(path.join(root, 'node_modules/.bin/tsc'), ['-p', cwd], { encoding: 'utf8' });
  assert.equal(tsc.status, 0, tsc.stdout.slice(0, 2000));
  const { build: esbuild } = await installed('esbuild');
  await esbuild({ entryPoints: [path.join(cwd, 'app.tsx')], bundle: true, outdir: path.join(cwd, 'out'), format: 'esm', jsx: 'automatic', tsconfig: path.join(cwd, 'tsconfig.json'), loader: { '.woff2': 'file' }, logLevel: 'silent' });
  assert.ok(fs.readFileSync(path.join(cwd, 'out/app.css'), 'utf8').includes('.fui-button'));
});

// The pages carry other people's code in their bundles, and its licence asks to come along. It is read from what was bundled,
// so a package that joins or is updated brings its own.
test('whoever wrote what the pages are bundled with is named beside them, with their licence', async () => {
  const notice = fs.readFileSync(path.join(site, 'third-party.txt'), 'utf8');
  const { version } = JSON.parse(read('node_modules/preact/package.json'));
  assert.match(notice, new RegExp(`^preact ${version.replaceAll('.', '\\.')}, MIT, https://github.com/preactjs/preact$`, 'm'));
  assert.ok(notice.includes(read('node_modules/preact/LICENSE').trim()), 'the licence itself');
  const scripts = fs.readdirSync(path.join(site, 'assets')).filter((f) => f.endsWith('.js'));
  for (const f of scripts) assert.match(fs.readFileSync(path.join(site, 'assets', f), 'utf8'), /^\/\*! .*third-party\.txt/, `${f} says where it is`);
});

test('the gallery and FinUI create both say what one takes home: React components in TypeScript', () => {
  for (const page of ['index.html', 'create/index.html']) {
    const said = /<meta name="description" content="([^"]+)"/.exec(fs.readFileSync(path.join(site, page), 'utf8'))[1];
    assert.match(said, /React components in TypeScript/, page);
  }
  assert.match(read('site/create/create.tsx'), /sub="[^"]*React components in TypeScript/, 'under the title of FinUI create');
});
