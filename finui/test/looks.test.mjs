// p/<axis>/<option>.css is kept in the repository for what reads FinUI without Node (its Rust package): held to what
// tools/build-looks.mjs writes today, every file and nothing else.
import { test } from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path';
import { ROOT, from } from '../finui.mjs';
const { looks } = await from('tools/build-looks.mjs');
const root = ROOT;
test('the look files in p/ are what build-looks.mjs writes', () => {
  const want = new Map(looks(JSON.parse(fs.readFileSync(path.join(root, 'create/presets.json'), 'utf8'))));
  const have = fs.readdirSync(path.join(root, 'p'), { recursive: true }).map((f) => `p/${f}`).filter((f) => f.endsWith('.css'));
  assert.deepEqual(have.sort(), [...want.keys()].sort(), 'run node tools/build-looks.mjs');
  for (const [f, css] of want) assert.equal(fs.readFileSync(path.join(root, f), 'utf8'), css, `${f}: run node tools/build-looks.mjs`);
});
