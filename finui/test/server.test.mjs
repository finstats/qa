// Drawn on a server, as Next.js and the like do before the browser has anything: no window and no document to reach for.
// A <Toaster> that went straight for document.body broke the build of every app that had one in its layout.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { ROOT } from '../finui.mjs';

const { build } = createRequire(path.join(ROOT, 'package.json'))('esbuild');
const named = (dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.tsx')).map((f) => path.join(ROOT, dir, f));

test('every example is drawn on a server, without a browser and without a complaint', async () => {
  assert.equal(typeof document, 'undefined', 'this test is only one without a page');
  const files = [...named('examples')];
  const entry = files.map((f, i) => `export * as e${i} from ${JSON.stringify(f)};`).join('\n') + `
    export { renderToString } from 'react-dom/server'; export { createElement as h } from 'react';
    export { Toaster } from '@/components/ui/toast'; export { Tooltip } from '@/components/ui/tooltip'; export { IconMotion } from '@/components/ui/animated-icon';`;
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'finui-server-')), 'all.mjs');
  await build({ stdin: { contents: entry, resolveDir: ROOT, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', outfile: out, jsx: 'automatic', logLevel: 'error',
    tsconfig: path.join(ROOT, 'tsconfig.json'), banner: { js: "import { createRequire as requireFromNode } from 'node:module'; const require = requireFromNode(import.meta.url);" } });
  const all = await import(pathToFileURL(out));
  const said = [], error = console.error;
  console.error = (...words) => said.push(words.join(' '));
  let drawn = 0;
  try {
    for (const [i, file] of files.entries()) {
      for (const [name, Component] of Object.entries(all[`e${i}`])) {
        if (typeof Component !== 'function' || !/^[A-Z]/.test(name)) continue;
        assert.doesNotThrow(() => all.renderToString(all.h(Component)), `${path.basename(file)}: <${name}>`);
        drawn++;
      }
    }
  } finally { console.error = error; fs.rmSync(path.dirname(out), { recursive: true }); }
  assert.ok(drawn >= named('examples').length, `${drawn} drawn`);
  // What an app draws once, at its root, whatever the page: the layout of a Next.js app.
  for (const Root of [all.Toaster, all.Tooltip, all.IconMotion]) assert.doesNotThrow(() => all.renderToString(all.h(Root)), Root.name);
  assert.deepEqual(said, []);
});
