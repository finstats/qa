// The search's rules apart from any page: the shape it grows out of (the control or the menu that opened it)
// and moving through the results. Pure, so held here; the QA stage opens it in every menu.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './files.mjs';
const { cut, step, flat } = await load('components/ui/search.plan.ts');

test('a place that was not there opens out of the control: clipped to it, as far as it lies inside', () => {
  // The shape it starts from keeps the corners of what it grows out of: a dock's, a button's.
  assert.equal(cut({ x: 100, y: 560, w: 300, h: 40 }, { x: 100, y: 200, w: 300, h: 400 }, 20), 'inset(360px 0px 0px 0px round 20px)', 'a dock at the foot of the card it becomes');
  const host = { x: 100, y: 200, w: 300, h: 400 };
  assert.equal(cut({ x: 150, y: 250, w: 40, h: 40 }, host), 'inset(50px 210px 310px 50px round 24px)');
  assert.equal(cut({ x: 0, y: 0, w: 40, h: 40 }, host), 'inset(0px 300px 400px 0px round 24px)', 'a control outside it: the reveal starts at the nearest corner');
  assert.equal(cut({ x: 380, y: 590, w: 100, h: 100 }, host), 'inset(390px 0px 0px 280px round 24px)', 'past its far edges, clamped there');
});

test('arrows move through the results and wrap; nothing to move through stays at nothing', () => {
  assert.equal(step(0, 1, 5), 1);
  assert.equal(step(4, 1, 5), 0, 'past the last, the first');
  assert.equal(step(0, -1, 5), 4, 'before the first, the last');
  assert.equal(step(2, 0, 5), 2);
  assert.equal(step(0, 1, 0), -1);
  assert.equal(step(7, 1, 3), 0, 'from past the end, after the list shrank');
});

test('the rows of every group, in order, and only groups with rows', () => {
  const groups = [{ title: 'Pages', rows: [{ label: 'a' }, { label: 'b' }] }, { title: 'People', rows: [] }, { title: 'Titles', rows: [{ label: 'c' }] }];
  assert.deepEqual(flat(groups).map((r) => r.label), ['a', 'b', 'c']);
  assert.deepEqual(flat([]), []);
});
