// FinMotion's logo, the owner's choice (2026-10-08): the play triangle with the frames it just left behind it, in
// FinMotion's amber. Where it stands alone (the README, the favicon) it sits on the rounded tile, site/logo.svg; inside
// the site's top bar it is the bare mark, one file per theme (a darker amber by day, for the paper).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, from } from '../finmotion.mjs';
const { build } = await from('tools/build-site.mjs');

const root = ROOT;
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const stops = (svg) => [...svg.matchAll(/<stop[^>]*stop-color="([^"]+)"/g)].map((m) => m[1].toLowerCase());
const frames = (svg) => [...svg.matchAll(/<g opacity="([\d.]+)"><path/g)].map((m) => m[1]);

test('site/logo.svg is the onion skin on the rounded tile, in amber', () => {
  const svg = read('site/logo.svg');
  assert.match(svg, /<rect width="64" height="64" rx="15"/, 'the rounded tile');
  assert.deepEqual(stops(svg), ['#33291d', '#1a1510', '#ffd89a', '#e8891c'], 'the tile, then the mark');
  assert.deepEqual(frames(svg), ['0.2', '0.45', '1'], 'two frames left behind, then the triangle');
});

test('the marks are the same triangles with no tile, an amber for each theme', () => {
  for (const [file, want] of [['site/mark-light.svg', ['#d9821a', '#9e5307']], ['site/mark-dark.svg', ['#ffd89a', '#e8891c']]]) {
    const svg = read(file);
    assert.doesNotMatch(svg, /<rect/, `${file}: no tile`);
    assert.deepEqual(stops(svg), want, file);
    assert.deepEqual(frames(svg), ['0.2', '0.45', '1'], file);
  }
});

test('the README opens on the tile and the site wears it as its favicon', async () => {
  assert.match(read('README.md').split('\n')[0], /<img src="site\/logo\.svg"/);
  assert.match(read('site/index.html'), /<link rel="icon" href="site\/logo\.svg" type="image\/svg\+xml">/);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'finmotion-logo-'));
  try { await build(out); for (const f of ['logo.svg', 'mark-light.svg', 'mark-dark.svg']) assert.ok(fs.existsSync(path.join(out, 'site', f)), f); }
  finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('the top bar draws both marks before the name, and the stylesheet shows the one for the theme', () => {
  assert.match(read('site/app.tsx'), /name: <><Mark theme="light" \/><Mark theme="dark" \/>FinMotion<\/>/);
  assert.match(read('site/app.tsx'), /className=\{`site-logo site-logo--\$\{theme\}`\} src=\{`site\/mark-\$\{theme\}\.svg`\}/);
  const css = read('site/site.css');
  assert.match(css, /\.site-logo--dark \{ display: none; \}/, 'by day, the dark one is hidden');
  assert.match(css, /:root\[data-theme="dark"\] \.site-logo--light \{ display: none; \}/, 'chosen dark, the light one is hidden');
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{ :root:not\(\[data-theme="light"\]\) \.site-logo--light \{ display: none; \}/, 'a dark device, unless light was chosen');
});

test('the marks hold the whole drawing: no triangle runs off the edge, its rounded stroke included', () => {
  for (const file of ['site/mark-light.svg', 'site/mark-dark.svg']) {
    const svg = read(file);
    const [x, y, w, h] = svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
    const half = Number(svg.match(/stroke-width="([\d.]+)"/)[1]) / 2;
    const points = [...svg.matchAll(/<path d="([^"]+)"/g)].flatMap((m) => [...m[1].matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((p) => [Number(p[1]), Number(p[2])]));
    for (const [px, py] of points) {
      assert.ok(px - half >= x && px + half <= x + w && py - half >= y && py + half <= y + h, `${file}: ${px},${py} is outside ${x} ${y} ${w} ${h}`);
    }
  }
});
