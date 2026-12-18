// Data reaches the page as text, never as markup, and an address is never a script: what h() and s() once held for every
// element now rests on React, so what React does not hold is held here. FinUI writes markup in one place (an icon's own
// static paths), a frame's document is a constant, and React itself refuses a javascript: link. Preact does not: an app on
// it has a guard of its own, and its tests read the same cases (addresses.mjs).
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FINE, SCRIPTS } from './addresses.mjs';
import { read, ROOT } from './files.mjs';
import { complaints, runtime } from './render.mjs';

const code = ['components', 'lib', 'gallery', 'examples', 'blocks', 'site'].flatMap((dir) =>
  fs.readdirSync(path.join(ROOT, dir), { recursive: true }).filter((f) => /\.tsx?$/.test(f)).map((f) => `${dir}/${f}`));

test('markup is written in one place: an icon’s own static paths', () => {
  const writes = /dangerouslySetInnerHTML|\b(?:inner|outer)HTML\s*=|insertAdjacentHTML|document\.write/;
  assert.deepEqual(code.filter((f) => writes.test(read(f))), ['components/ui/icon.tsx']);
  assert.match(read('components/ui/icon.tsx'), /dangerouslySetInnerHTML: \{ __html: iconPaths\(name\) \}/);
});

test('what looks like markup is shown as the words it is', async () => {
  const { mount, ui, h } = await runtime();
  const words = '<img src=x onerror=alert(1)>';
  const view = await mount(h(ui.Card, { title: words, sub: words }, h(ui.Status, {}, words), h(ui.Icon, { name: words })));
  assert.equal(view.root.querySelector('img'), null);
  assert.equal(view.root.textContent, words.repeat(3));
  view.unmount();
});

test('a frame’s document is a constant in standards mode, and nobody else writes one', () => {
  assert.deepEqual(code.filter((f) => /srcdoc/i.test(read(f))), ['site/preview-frame.tsx']);
  const frame = read('site/preview-frame.tsx');
  const [, document] = /^const EMPTY = '([^'\n]+)';$/m.exec(frame);
  assert.match(document, /^<!doctype html><html lang="en">/);
  assert.match(document, /<body><\/body><\/html>$/);
  assert.deepEqual([...frame.matchAll(/srcDoc=(\S+)/g)].map((m) => m[1]), ['{EMPTY}']);
});

test('on React, a link is set as given, and one that is a script is not', async () => {
  const { mount, ui, h } = await runtime('react');
  const hrefOf = async (href) => {
    const view = await mount(h(ui.Button, { href }, 'Open'));
    const set = view.root.querySelector('a').getAttribute('href');
    view.unmount();
    return set;
  };
  for (const ok of FINE) assert.equal(await hrefOf(ok), ok);
  await complaints(async () => { for (const no of SCRIPTS) assert.notEqual(await hrefOf(no), no, JSON.stringify(no)); });
});
