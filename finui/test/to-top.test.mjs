// to-top: it shows once a page is far from its top, and rests in the bottom-right corner clear of what else keeps it. The
// dock leaves that corner free, so on the desktop it rests low beside the dock, not stacked above it. Pure, so held here.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './files.mjs';
import fs from 'node:fs';
import { inFinUI } from '../finui.mjs';
const { shown, rest, GAP } = await load('components/ui/to-top.plan.ts');
const desktop = await load('components/ui/desktop-nav.plan.ts');
const mobile = await load('components/ui/mobile-nav.plan.ts');

const css = fs.readFileSync(inFinUI('components/ui/to-top.css'), 'utf8');

test('it shows only once the page is further than `after` from its top', () => {
  assert.equal(shown(0), false);
  assert.equal(shown(400), false);
  assert.equal(shown(401), true);
  assert.equal(shown(120, 100), true);
});

test('it rests GAP beyond the most anything keeps of the corner, each side on its own', () => {
  assert.deepEqual(rest(), { bottom: GAP, right: GAP });
  assert.deepEqual(rest([{ bottom: 26 }, { right: 220 }, null]), { bottom: 26 + GAP, right: 220 + GAP });
  assert.deepEqual(rest([{ bottom: 64, right: 0 }, { bottom: 26 }], 12), { bottom: 76, right: 12 });
});

test('the dock floats in the middle of the bottom and leaves the corner free; a menu on the right keeps its width', () => {
  assert.deepEqual(desktop.cornerOf('dock', 'right'), { bottom: 0, right: 0 }, 'the dock has no side');
  for (const s of desktop.STYLES) {
    assert.equal(desktop.cornerOf(s.key, 'left').right, 0, `${s.key} on the left`);
    assert.equal(desktop.cornerOf(s.key, 'right').right, s.edge === 'side' ? s.size : 0, `${s.key} on the right`);
    assert.equal(desktop.cornerOf(s.key, 'left').bottom, 0, `${s.key}: nothing of the desktop menu is in the corner's bottom`);
  }
  assert.deepEqual(rest([desktop.cornerOf('dock')]), { bottom: GAP, right: GAP }, 'beside the dock, as low as the corner allows');
});

test('on a phone it stands above what the menu keeps at the bottom right, and no higher than the menu’s own space', () => {
  const c = (k) => mobile.cornerOf(k).bottom;
  assert.equal(c('tabs'), 64, 'above the tab bar');
  assert.equal(c('arc'), 72, 'above the arc’s button');
  assert.equal(c('address'), 62, 'above the address pill');
  assert.equal(c('peek'), 0); assert.equal(c('full'), 0);
  for (const s of mobile.STYLES) assert.ok(s.corner <= s.space, `${s.key}: its corner is within the space it keeps`);
  assert.equal(c('no-such-style'), c('tabs'), 'a style nobody knows is the tab bar');
});

test('hidden, it is gone to the keyboard and a screen reader too, and it moves on --ease', () => {
  assert.match(css, /\.fui-to-top \{[^}]*visibility: hidden;/);
  assert.match(css, /\.fui-to-top\.is-shown \{[^}]*visibility: visible;/);
  assert.match(css, /bottom: calc\(var\(--fui-to-top-bottom\) \+ env\(safe-area-inset-bottom, 0px\)\)/, 'above the safe area');
  assert.match(css, /transition: opacity var\(--ease\)/, 'on --ease, which Motion: Off sets to 0s');
  assert.ok(!/--spring-/.test(css), 'nothing of FinMotion: it moves without it');
});
