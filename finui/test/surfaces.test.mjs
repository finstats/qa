// What floats over the page is one kind of surface: a dialog, a dropdown, a popover, the dock, a search card. Each stands on
// --bg-2 with its --border hairline; the tooltip's lift (--bg-lift, --tooltip-bg) belongs to tooltips alone, and a surface
// that hid its edge read as a different material from everything else FinUI floats.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inFinUI } from '../finui.mjs';

const registry = JSON.parse(fs.readFileSync(inFinUI('registry.json'), 'utf8'));
const css = registry.components.flatMap((c) => c.files.filter((f) => f.endsWith('.css')).map((f) => [c.name, f]));
const rules = (file) => [...fs.readFileSync(inFinUI(`${file}`), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selector, body]) => ({ selector: selector.trim(), body }));

test('the tooltip’s lift is the tooltip’s alone', () => {
  const wrong = [];
  for (const [name, file] of css) {
    if (name === 'tooltip') continue;
    for (const { selector, body } of rules(file)) {
      // A tooltip drawn by another component (a dock's name beside its icon) is still a tooltip.
      if (selector.split(',').every((s) => /__tip\b/.test(s))) continue;
      if (/var\(--(bg-lift|tooltip-bg)\)/.test(body)) wrong.push(`${file}: ${selector}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('a surface keeps its edge: no hairline hidden away', () => {
  const wrong = [];
  // A floating surface is a rule that sets a ground and a shadow; a ghost button or a chip may well go without an edge.
  const floats = (body) => /background:/.test(body) && /box-shadow:\s*(?!none|var\(--card-shadow\))/.test(body);
  for (const [, file] of css) for (const { selector, body } of rules(file)) if (floats(body) && /border-color:\s*transparent/.test(body)) wrong.push(`${file}: ${selector}`);
  assert.deepEqual(wrong, []);
});
