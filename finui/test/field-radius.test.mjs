// A search field is a field wherever it is drawn: the search's own bar, a menu's search button, the command bar's name, a
// phone menu's search, the address bar. Each rounds its corners as fields do (--radius-field), so the preset's choice for
// fields reaches every one of them, and a field never looks one way in a sidebar and another in the dock.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inFinUI } from '../finui.mjs';

const FIELDS = ['fui-search__bar', 'fui-search__input', 'fui-desktop-nav__search-btn', 'fui-desktop-nav__trigger', 'fui-mobile-nav__search', 'fui-mobile-nav__pill'];
const FILES = ['components/ui/search.css', 'components/ui/desktop-nav.css', 'components/ui/mobile-nav.css'];

/** Every rule of a stylesheet: its selector and the border-radius it sets, if any. */
function radii(file) {
  const css = fs.readFileSync(inFinUI(`${file}`), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selector, body]) => ({ selector: selector.trim(), radius: (/(?:^|;)\s*border-radius:\s*([^;]+)/.exec(body) || [])[1] }))
    .filter((r) => r.radius);
}

test('every search field rounds its corners as a field does, so the preset reaches it', () => {
  const wrong = [];
  let seen = 0;
  for (const file of FILES) {
    for (const { selector, radius } of radii(file)) {
      // The rule's subject (the last compound of each selector in the list) is a field.
      // The dock draws its search as an icon among icons, not as a field: there it is a button like its neighbours.
      const subjects = selector.split(',').map((s) => s.trim()).filter((s) => !/--dock .fui-desktop-nav__search-btn$/.test(s)).map((s) => s.split(/\s+|>/).pop());
      if (!subjects.some((s) => FIELDS.some((f) => new RegExp(`\\.${f}(--[\\w-]+)?(?![\\w-])`).test(s)))) continue;
      seen += 1;
      if (radius.trim() !== 'var(--radius-field)') wrong.push(`${file}: ${selector} { border-radius: ${radius.trim()} }`);
    }
  }
  assert.ok(seen >= FIELDS.length, `only ${seen} rules looked at`);
  assert.deepEqual(wrong, []);
});
