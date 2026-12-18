// The context menu's rules apart from any page: where it opens beside the point that was pressed (and so the point it
// grows out of), moving through its items with the keys, finding one by typing, and when a touch held still is a
// long-press. Pure, so held here; the QA stage opens it on finstats' pages.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './files.mjs';
const { place, step, edge, typeahead, held, LONG_PRESS_MS, SLOP_PX } = await load('components/ui/context-menu.plan.ts');

const view = { w: 1000, h: 800 };
const size = { w: 200, h: 160 };

test('it opens below and to the right of the point, and grows out of that point', () => {
  assert.deepEqual(place({ x: 100, y: 120 }, size, view), { left: 100, top: 120, origin: '0px 0px' });
});

test('with no room to the right it opens to the left of the point, and with none below, above it', () => {
  assert.deepEqual(place({ x: 900, y: 120 }, size, view), { left: 700, top: 120, origin: '200px 0px' });
  assert.deepEqual(place({ x: 100, y: 750 }, size, view), { left: 100, top: 590, origin: '0px 160px' });
  assert.deepEqual(place({ x: 900, y: 750 }, size, view), { left: 700, top: 590, origin: '200px 160px' }, 'a corner: both');
});

test('a menu that fits neither way is held inside the window, and still grows out of the point as near as it can', () => {
  const tall = { w: 200, h: 700 };
  // 120 + 700 is past the foot and 120 − 700 past the top: it stands 8 px from the foot.
  assert.deepEqual(place({ x: 100, y: 120 }, tall, view), { left: 100, top: 92, origin: '0px 28px' });
  const wide = { w: 990, h: 160 };
  assert.deepEqual(place({ x: 500, y: 100 }, wide, view), { left: 8, top: 100, origin: '492px 0px' }, 'wider than the room: from the left margin');
});

const items = [{ label: 'Open' }, { label: 'Open in a new tab' }, { separator: true }, { label: 'Add to watchlist', disabled: true }, { label: 'Copy link' }];

test('arrows step over separators and what cannot be chosen, and wrap', () => {
  assert.equal(step(items, 0, 1), 1);
  assert.equal(step(items, 1, 1), 4, 'past the separator and the disabled row');
  assert.equal(step(items, 4, 1), 0, 'past the last, the first');
  assert.equal(step(items, 0, -1), 4, 'before the first, the last');
  assert.equal(step(items, -1, 1), 0, 'from nothing chosen: the first');
  assert.equal(step(items, -1, -1), 4, 'from nothing chosen, upwards: the last');
  assert.equal(step([{ separator: true }, { label: 'x', disabled: true }], -1, 1), -1, 'nothing that can be chosen');
});

test('Home and End go to the first and the last that can be chosen', () => {
  assert.equal(edge(items, 'first'), 0);
  assert.equal(edge(items, 'last'), 4);
  assert.equal(edge([{ label: 'a', disabled: true }, { label: 'b' }, { label: 'c', disabled: true }], 'first'), 1);
  assert.equal(edge([{ label: 'a', disabled: true }, { label: 'b' }, { label: 'c', disabled: true }], 'last'), 1);
});

test('typing finds the next item that starts with what was typed, from after the current one, ignoring case and accents', () => {
  assert.equal(typeahead(items, 0, 'o'), 1, 'the next "O…", not the one already on');
  assert.equal(typeahead(items, 1, 'o'), 0, 'and round again');
  assert.equal(typeahead(items, 0, 'open in'), 1, 'several letters typed quickly are one word');
  assert.equal(typeahead(items, 0, 'a'), -1, 'a row that cannot be chosen is not found');
  assert.equal(typeahead(items, 0, 'C'), 4);
  assert.equal(typeahead([{ label: 'Élan' }, { label: 'Kept' }], 1, 'e'), 0);
  assert.equal(typeahead(items, 0, 'z'), -1);
});

test('a touch is a long-press once it has been held long enough without wandering', () => {
  assert.equal(held({ ms: LONG_PRESS_MS, dx: 0, dy: 0 }), true);
  assert.equal(held({ ms: LONG_PRESS_MS - 1, dx: 0, dy: 0 }), false, 'too soon');
  assert.equal(held({ ms: LONG_PRESS_MS + 200, dx: SLOP_PX, dy: 0 }), true, 'a finger is never quite still');
  assert.equal(held({ ms: LONG_PRESS_MS + 200, dx: 8, dy: 8 }), false, 'it wandered: that is a scroll');
});
