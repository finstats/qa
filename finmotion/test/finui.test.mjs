// What FinMotion takes for granted of FinUI, held against the FinUI beside it: the classes its parts look for are ones FinUI
// draws, the components it says it moves are there, and what FinUI moves itself (a phone's sheets) it leaves alone.
// node --test qa/test/   (FinMotion is the folder above qa/, or FINMOTION_DIR; FinUI is ../finui beside it, or FINUI_DIR)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import './lab/ts.mjs';
import { ROOT } from '../finmotion.mjs';

const DIR = ROOT;
const FINUI = path.resolve(process.env.FINUI_DIR || path.join(DIR, '../finui'));
const read = (f, from = DIR) => fs.readFileSync(path.join(from, f), 'utf8');
const bare = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
const registry = JSON.parse(read('registry.json'));
const finui = JSON.parse(read('registry.json', FINUI));
const shipped = [...registry.foundation, ...registry.parts.flatMap((p) => p.files), ...registry.components.flatMap((c) => c.files)];
const sheets = shipped.filter((f) => f.endsWith('.css'));
const { PARTS } = await import(path.join(DIR, 'parts/index.ts'));

test('every part moves a component FinUI has, and every FinUI class FinMotion names is one FinUI draws', () => {
  const have = new Set(finui.components.map((c) => c.name));
  assert.deepEqual(registry.parts.filter((p) => !have.has(p.finui)).map((p) => p.name), [], 'parts of a component that is gone');
  const drawn = new Set(finui.components.flatMap((c) => c.files).flatMap((f) => bare(read(f, FINUI)).match(/fui-[a-z0-9_-]+/g) || []));
  const gone = shipped.flatMap((f) => (bare(read(f)).match(/fui-[a-z0-9_-]+/g) || []).filter((c) => !drawn.has(c)).map((c) => `${f}: ${c}`));
  assert.deepEqual(gone, []);
});

test('the parts motion() runs are the registry’s, each with its module', () => {
  const scripted = registry.parts.filter((p) => p.files.includes(`parts/${p.name}.ts`)).map((p) => p.name);
  assert.deepEqual(PARTS.map((p) => p.name), scripted);
});

// ---- a phone's sheets move as FinUI moves them (the owner's decision): its sheet, and the phone menu's
const SHEET = /fui-sheet|fui-mobile-nav/;
/** A selector that can only be something FinUI or FinMotion named, and not a sheet: the element it styles (its last
 *  compound, what :not(), :has() and :is() say taken out) has such a class or FinMotion's own attribute (data-fm-), or is the child of an element of FinMotion's. */
const leavesSheets = (selector) => {
  let s = selector.trim();
  for (let was = ''; was !== s;) { was = s; s = s.replace(/\([^()]*\)/g, ''); }
  return !SHEET.test(selector) && (/\.(fui|fm)-|\[data-fm-/.test(s.split(/[\s>+~]+/).pop()) || /\.fm-[\w-]+\s*>\s*[^\s>+~]+$/.test(s));
};
const rules = (css) => [...bare(css).replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)]
  .map((m) => ({ selectors: m[1].trim(), body: m[2] })).filter((r) => !r.selectors.startsWith('@'));

test('the rule about sheets catches what would move one, and lets a part’s own selector by', () => {
  for (const s of ['.fui-sheet', '.is-open > .fui-sheet', '.fui-mobile-nav__sheet', '[role="dialog"]', '*', '.fui-modal__overlay > div', ':not(.fui-modal)']) assert.equal(leavesSheets(s), false, s);
  for (const s of ['.fui-modal:not(.fui-drawer)', '.fui-drawer--bottom.fui-modal:has(.x:active)', '.fm-film .fui-progress__fill', '.fui-poster.fm-light', '.fm-odometer__reel > span', '[data-fm-rolling]']) assert.equal(leavesSheets(s), true, s);
});

test('a phone’s sheets are FinUI’s to move: no stylesheet, selector or script of FinMotion reaches .fui-sheet or the phone menu', () => {
  for (const f of sheets) {
    for (const { selectors, body } of rules(read(f))) {
      // The page itself only carries FinMotion's own tokens: none of FinUI's is set, so nothing FinUI times by one changes.
      if (selectors === ':root') { for (const d of body.split(';').map((x) => x.trim()).filter(Boolean)) assert.match(d, /^--(fm|spring)-/, `${f}: :root { ${d.slice(0, 40)} }`); continue; }
      for (const s of selectors.split(/,(?![^(]*\))/)) assert.ok(leavesSheets(s), `${f}: ${s.trim()}`);
    }
  }
  for (const p of PARTS) for (const s of p.selector.split(/,(?![^(]*\))/)) assert.ok(leavesSheets(s), `${p.name}: ${s}`);
  for (const f of shipped.filter((x) => /\.tsx?$/.test(x))) assert.ok(!SHEET.test(bare(read(f))), `${f} names a sheet`);
  assert.ok(!registry.parts.some((p) => ['sheet', 'mobile-nav'].includes(p.finui)), 'and no part is made for one');
});
