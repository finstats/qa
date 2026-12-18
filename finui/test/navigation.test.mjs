// The rules of FinUI's navigation and structure, apart from any page: how the keys move between tabs, how a long trail
// of places shortens, which steps of a wizard can be gone to, how events fall into days, how many faces a group shows,
// and where a shelf glides to. Pure, so held here.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './files.mjs';
const { nextTab } = await load('components/ui/tabs.plan.ts');
const { collapse } = await load('components/ui/breadcrumb.plan.ts');
const { reachable, stateOf } = await load('components/ui/steps.plan.ts');
const { byDay } = await load('components/ui/timeline.plan.ts');
const { fit } = await load('components/ui/avatar-group.plan.ts');
const { target, ends } = await load('components/ui/shelf.plan.ts');

test('arrows move between tabs and wrap, Home and End go to the ends, and a tab that is off is stepped over', () => {
  const off = [false, false, true, false];
  assert.equal(nextTab(0, 'ArrowRight', off), 1);
  assert.equal(nextTab(1, 'ArrowRight', off), 3, 'past the one that is off');
  assert.equal(nextTab(3, 'ArrowRight', off), 0, 'and round');
  assert.equal(nextTab(0, 'ArrowLeft', off), 3);
  assert.equal(nextTab(2, 'Home', off), 0);
  assert.equal(nextTab(0, 'End', off), 3);
  assert.equal(nextTab(1, 'Enter', off), null, 'not a key that moves');
});

test('a long trail keeps its first place and its last ones, the rest one step behind an ellipsis', () => {
  const trail = ['Home', 'Libraries', 'Shows', 'Low Orbit', 'Season 2', 'Episode 5'];
  assert.deepEqual(collapse(trail, 4), ['Home', null, 'Season 2', 'Episode 5']);
  assert.deepEqual(collapse(trail.slice(0, 3), 4), ['Home', 'Libraries', 'Shows'], 'short enough: all of it');
});

test('a wizard goes back to any step done and forward one at a time; each step says what it is', () => {
  assert.equal(reachable(0, 2, [0, 1]), true, 'back to a step done');
  assert.equal(reachable(3, 2, [0, 1, 2]), true, 'the next, once this one is done');
  assert.equal(reachable(3, 2, [0, 1]), false, 'not past a step not done');
  assert.equal(reachable(4, 2, [0, 1, 2]), false, 'never two ahead');
  assert.equal(stateOf(1, 2, [0, 1]), 'done');
  assert.equal(stateOf(2, 2, [0, 1]), 'current');
  assert.equal(stateOf(3, 2, [0, 1]), 'later');
});

test('events fall into the local days they happened on, newest day first, in their order within it', () => {
  const at = (d, h) => new Date(2026, 9, d, h).getTime();
  const days = byDay([{ at: at(4, 21), what: 'a' }, { at: at(5, 9), what: 'b' }, { at: at(4, 8), what: 'c' }, { at: at(5, 22), what: 'd' }]);
  assert.deepEqual(days.map((d) => [d.day, d.events.map((e) => e.what)]), [['2026-10-05', ['d', 'b']], ['2026-10-04', ['a', 'c']]]);
});

test('a group of faces shows as many as fit and says how many more there are', () => {
  assert.deepEqual(fit(['a', 'b', 'c'], 5), { shown: ['a', 'b', 'c'], more: 0 });
  assert.deepEqual(fit(['a', 'b', 'c', 'd', 'e', 'f'], 4), { shown: ['a', 'b', 'c'], more: 3 }, 'the last place says +3 rather than a fourth face');
});

test('a shelf glides a page of whole cards at a time, never past its ends, and knows when it is at one', () => {
  const box = { left: 0, width: 1000, scrollWidth: 3000, card: 210 };
  assert.equal(target(0, 1, box), 840, 'four whole cards on');
  assert.equal(target(840, -1, box), 0);
  assert.equal(target(1900, 1, box), 2000, 'not past the end');
  assert.deepEqual(ends(0, box), { start: true, end: false });
  assert.deepEqual(ends(2000, box), { start: false, end: true });
  assert.deepEqual(ends(1999.5, box), { start: false, end: true }, 'a half pixel short is the end');
});
