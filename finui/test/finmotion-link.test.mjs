// FinMotion is how FinUI moves, put on top of it: FinUI stays still and plain, and names FinMotion only as a way on: a
// link in the bar the gallery and FinUI create share, beside GitHub. Nothing of FinMotion is in FinUI.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { read, ROOT } from './files.mjs';

test('the bar links FinMotion’s site, just before GitHub, and both pages wear that bar', () => {
  assert.match(read('site/addresses.ts'), /FINMOTION = 'https:\/\/finmotion\.finstats\.no\/'/);
  const hrefs = [...read('site/site-bar.tsx').matchAll(/href: (\S+), label: '([^']+)'/g)].map((m) => m[2]);
  assert.deepEqual(hrefs, ['Components', 'Blocks', 'Foundation', 'Create', 'FinMotion', 'GitHub']);
  for (const page of ['site/gallery/gallery.tsx', 'site/create/create.tsx']) assert.match(read(page), /<SiteBar /, page);
});

test('FinUI imports nothing of FinMotion', () => {
  for (const dir of ['components', 'lib', 'examples', 'gallery', 'blocks', 'site']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir), { recursive: true }).filter((x) => /\.tsx?$/.test(x))) {
      assert.ok(!/from\s+['"][^'"]*finmotion/i.test(read(`${dir}/${f}`)), `${dir}/${f} imports FinMotion`);
    }
  }
});
