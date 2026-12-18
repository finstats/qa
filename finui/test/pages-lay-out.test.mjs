// The site and FinUI create are made of FinUI: their own stylesheets lay out what FinUI's components draw and draw
// nothing themselves: no colour, ground, edge, corner, shadow or type of their own. Anything a page draws by hand is a
// part FinUI lacks, and belongs in a component, where the gallery shows it and a preset reaches it.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inFinUI } from '../finui.mjs';

const PAGES = ['site/site.css', 'site/gallery/gallery.css', 'site/create/create.css', 'site/create/preview.css'];
const read = (f) => fs.readFileSync(inFinUI(`${f}`), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// Where a thing goes and how much room it takes: position, size, spacing, grid and flex, overflow, how text flows.
const LAYOUT = /^(--[a-z0-9-]+|display|position|top|right|bottom|left|inset(-[a-z-]+)?|z-index|float|clear|box-sizing|(min-|max-)?(width|height|block-size|inline-size)|aspect-ratio|margin(-[a-z-]+)?|padding(-[a-z-]+)?|gap|row-gap|column-gap|grid(-[a-z-]+)?|flex(-[a-z-]+)?|order|align-[a-z]+|justify-[a-z]+|place-[a-z]+|overflow(-[a-z]+)?|overscroll-behavior(-[a-z]+)?|scrollbar-(width|gutter)|scroll-(margin|padding)(-[a-z-]+)?|scroll-behavior|columns|column-(count|width|span|fill)|break-(inside|before|after)|visibility|pointer-events|contain|isolation|content-visibility|white-space|text-overflow|word-break|overflow-wrap|hyphens|text-align|vertical-align|(-webkit-)?line-clamp|-webkit-box-orient|cursor|transform|transform-origin|translate|touch-action|user-select|-webkit-user-select)$/;
// A reset takes drawing away rather than adding it: an iframe's or a button's own edge and ground.
const RESET = /^(border(-[a-z-]+)?|background(-color)?|box-shadow|outline)$/;
const NOTHING = /^(0|none|transparent|0 none|none 0)$/;

function declarations(css) {
  const out = [];
  for (const m of css.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim();
    if (selector.startsWith('@')) continue;
    for (const d of m[2].split(';')) {
      const i = d.indexOf(':');
      if (i < 0) continue;
      out.push({ selector, prop: d.slice(0, i).trim().toLowerCase(), value: d.slice(i + 1).trim() });
    }
  }
  return out;
}

for (const file of PAGES) {
  test(`${file} lays out and draws nothing: every look on the page comes from a FinUI component`, () => {
    const drawn = declarations(read(file))
      .filter(({ prop, value }) => !LAYOUT.test(prop) && !(RESET.test(prop) && NOTHING.test(value)))
      .map(({ selector, prop, value }) => `${selector} { ${prop}: ${value} }`);
    assert.deepEqual(drawn, []);
  });
}

test('the rule reads what a page draws, and leaves what only places it', () => {
  const found = declarations('.a { display: grid; gap: 8px; border: 0; } .b { color: var(--text); border-radius: var(--radius); }')
    .filter(({ prop, value }) => !LAYOUT.test(prop) && !(RESET.test(prop) && NOTHING.test(value))).map((d) => d.prop);
  assert.deepEqual(found, ['color', 'border-radius']);
});
