// The arithmetic every FinUI chart shares, apart from any page: round steps on an axis, a value's place along it, stacks,
// the path of a line and of a ring's slice, how busy a heat cell is, and numbers said compactly. Pure, so held here.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './files.mjs';
const { niceTicks, linear, stack, linePath, slice, level, compact, runs } = await load('components/ui/chart.plan.ts');

test('an axis steps in round numbers that cover the data, about as many as asked for', () => {
  assert.deepEqual(niceTicks(0, 87, 5), [0, 20, 40, 60, 80, 100]);
  assert.deepEqual(niceTicks(0, 3.2, 4), [0, 1, 2, 3, 4]);
  assert.deepEqual(niceTicks(0, 1234, 4), [0, 500, 1000, 1500]);
  assert.deepEqual(niceTicks(0, 0, 4), [0, 1], 'nothing to show: still an axis');
  assert.deepEqual(niceTicks(0, 0.42, 4), [0, 0.2, 0.4, 0.6], 'no float dust: 0.6, not 0.6000000000000001');
  // Whole things (plays, people, seconds) are counted in whole steps: an axis of 0, 2.5, 5 printed as 0, 3, 5 lies.
  assert.deepEqual(niceTicks(0, 10, 4, { whole: true }), [0, 5, 10]);
  assert.deepEqual(niceTicks(0, 1, 4, { whole: true }), [0, 1]);
  assert.deepEqual(niceTicks(0, 2, 4, { whole: true }), [0, 1, 2]);
  assert.deepEqual(niceTicks(0, 87, 5, { whole: true }), [0, 20, 40, 60, 80, 100], 'whole steps already are whole');
  assert.deepEqual(niceTicks(0, 0, 4, { whole: true }), [0, 1]);
});

test('a value has a place along an axis, and a stack starts each part where the last ended', () => {
  const y = linear([0, 100], [200, 0]);
  assert.equal(y(0), 200); assert.equal(y(50), 100); assert.equal(y(100), 0);
  assert.deepEqual(stack([[3, 1], [2, 4], [1, 0]]), [[{ from: 0, to: 3 }, { from: 0, to: 1 }], [{ from: 3, to: 5 }, { from: 1, to: 5 }], [{ from: 5, to: 6 }, { from: 5, to: 5 }]]);
});

test('a line goes through its points; a slice of a ring is a path of its two arcs', () => {
  assert.equal(linePath([[0, 10], [5, 0], [10, 5]]), 'M0 10L5 0L10 5');
  assert.equal(linePath([]), '');
  const d = slice(50, 50, 40, 28, 0, Math.PI / 2);
  assert.match(d, /^M[\d.]+ [\d.]+A40 40 0 0 1 [\d.]+ [\d.]+L[\d.]+ [\d.]+A28 28 0 0 0 [\d.]+ [\d.]+Z$/);
  assert.match(slice(50, 50, 40, 28, 0, Math.PI * 1.5), /A40 40 0 1 1/, 'more than half: the large arc');
});

test('the moments something happened run together: each run is its first and last index', () => {
  assert.deepEqual(runs([0, 2, 3, 0, 1]), [[1, 2], [4, 4]]);
  assert.deepEqual(runs([1, 1, 1]), [[0, 2]], 'all along: one run');
  assert.deepEqual(runs([0, 0, 0]), [], 'nothing happened');
  assert.deepEqual(runs([]), []);
  assert.deepEqual(runs([0, null, 2, undefined]), [[2, 2]], 'a gap in the data is nothing');
});

test('a heat cell says how busy it is in a few steps; nothing is the empty step', () => {
  assert.equal(level(0, 10), 0);
  assert.equal(level(10, 10), 6);
  assert.equal(level(1, 10), 1, 'anything at all is at least the first step');
  assert.equal(level(5, 10), 3);
  assert.equal(level(3, 0), 0, 'a grid with nothing in it');
});

test('numbers are said compactly once they are long', () => {
  assert.equal(compact(0), '0');
  assert.equal(compact(1284), '1,284');
  assert.equal(compact(12900), '12.9K');
  assert.equal(compact(4200000), '4.2M');
  assert.equal(compact(100000), '100K');
});
