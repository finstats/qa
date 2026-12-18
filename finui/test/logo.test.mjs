// FinUI's logo, the owner's choice (2026-10-08): the play triangle built from blocks, in FinUI's teal. Where it stands
// alone (the README, the favicon) it sits on the rounded tile, logo.svg; inside a page (the site's top bar) it is the
// bare mark, one file per theme (a darker teal by day, for the paper), the stylesheet showing the one that fits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, from } from '../finui.mjs';
const { build } = await from('tools/build-site.mjs');

const root = ROOT;
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const stops = (svg) => [...svg.matchAll(/<stop[^>]*stop-color="([^"]+)"/g)].map((m) => m[1].toLowerCase());
const FILES = ['logo.svg', 'mark-light.svg', 'mark-dark.svg'];

test('logo.svg is the blocks on the rounded tile, in teal', () => {
  const svg = read('logo.svg');
  assert.match(svg, /<rect width="64" height="64" rx="15"/, 'the rounded tile');
  assert.deepEqual(stops(svg), ['#1f2f2d', '#121a19', '#9ff0e0', '#1fae95'], 'the tile, then the mark');
  assert.equal([...svg.matchAll(/<rect x=/g)].length, 10, 'four, three, two and one blocks');
});

test('the marks are the same blocks with no tile, a teal for each theme', () => {
  for (const [file, want] of [['mark-light.svg', ['#1a9a85', '#0d6b5c']], ['mark-dark.svg', ['#9ff0e0', '#1fae95']]]) {
    const svg = read(file);
    assert.doesNotMatch(svg, /width="64"/, `${file}: no tile`);
    assert.deepEqual(stops(svg), want, file);
    assert.equal([...svg.matchAll(/<rect x=/g)].length, 10, file);
  }
});

test('the README opens on the tile and the gallery wears it as its favicon', () => {
  assert.match(read('README.md').split('\n')[0], /<img src="logo\.svg"/);
  assert.match(read('site/index.html'), /<link rel="icon" href="logo\.svg" type="image\/svg\+xml">/);
});

test('the built site carries all three', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'finui-logo-'));
  try { await build(out); for (const f of FILES) assert.equal(fs.readFileSync(path.join(out, f), 'utf8'), read(f), f); }
  finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('the top bar draws both marks before the name, and the stylesheet shows the one for the theme', () => {
  assert.match(read('site/site-bar.tsx'), /name: <><Logo theme="light" \/><Logo theme="dark" \/>FinUI<\/>/);
  for (const page of ['site/index.html', 'site/create.html']) assert.match(read(page), /<link rel="stylesheet" href="site\.css">/, page);
  const css = read('site/site.css');
  assert.match(css, /\.site-logo--dark \{ display: none; \}/, 'by day, the dark one is hidden');
  assert.match(css, /:root\[data-theme="dark"\] \.site-logo--light \{ display: none; \}/, 'chosen dark, the light one is hidden');
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{ :root:not\(\[data-theme="light"\]\) \.site-logo--light \{ display: none; \}/, 'a dark device, unless light was chosen');
});
