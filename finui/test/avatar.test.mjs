// An avatar's wash is for its initials. With a picture in it, nothing is painted behind: a picture with a transparent or
// round edge would otherwise show the wash around it, a coloured ring nobody chose. When the picture fails, the initials
// come back and so does the wash.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inFinUI } from '../finui.mjs';

/** Every rule of the avatar's stylesheet: its selectors and its declarations. */
function rules() {
  const css = fs.readFileSync(inFinUI('components/ui/avatar.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selectors: selector.split(',').map((s) => s.trim()), body }));
}

test('an avatar paints its wash behind initials only, never behind a picture', () => {
  const all = rules();
  const plain = all.find((r) => r.selectors.includes('.fui-avatar'));
  assert.match(plain.body, /background:\s*var\(--wash-2\)/, 'initials sit on the wash');
  const pictured = all.find((r) => r.selectors.some((s) => /^\.fui-avatar:has\(\s*>?\s*img\s*\)$/.test(s)));
  assert.ok(pictured, 'a rule for an avatar that holds a picture');
  assert.match(pictured.body, /background:\s*(none|transparent)/, 'and it paints nothing behind it');
});
