// Every stylesheet's braces nest: a brace closed that was never opened ends nothing, and the browser throws away the rule
// after it. A stray one after the flame's keyframes stopped sparkle twinkling, with every count still even.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../finui.mjs';

const SKIP = new Set(['node_modules', '.git', '_site']);
const sheets = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  SKIP.has(e.name) ? [] : e.isDirectory() ? sheets(path.join(dir, e.name)) : e.name.endsWith('.css') ? [path.join(dir, e.name)] : []);

/** Where the braces of a stylesheet first go wrong, or null: a close with nothing open, or something left open at the end. */
function unbalanced(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/"[^"\n]*"|'[^'\n]*'/g, (s) => ' '.repeat(s.length));
  let depth = 0, line = 1;
  for (const ch of text) {
    if (ch === '\n') line++;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth < 0) return `line ${line}: closes nothing`;
  }
  return depth ? `${depth} left open at the end` : null;
}

test('the rule finds a stray brace even where the counts come out even', () => {
  assert.equal(unbalanced('a { b: c; }\n}\nd {'), 'line 2: closes nothing');
  assert.equal(unbalanced('a { content: "}"; } /* } */'), null);
  assert.equal(unbalanced('@media x { a { b: c; }'), '1 left open at the end');
});

test('every stylesheet in FinUI nests its braces', () => {
  const wrong = sheets(ROOT).map((f) => [path.relative(ROOT, f), unbalanced(fs.readFileSync(f, 'utf8'))]).filter(([, w]) => w);
  assert.deepEqual(wrong, []);
});
