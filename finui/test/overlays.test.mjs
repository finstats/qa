// The rules of FinUI's overlays and feedback, apart from any page: where a popover opens beside what it belongs to, how
// long a toast stays and how many are shown, and what a progress bar says about the time left. Pure, so held here.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './files.mjs';
const { beside } = await load('components/ui/popover.plan.ts');
const { lifetime, shown } = await load('components/ui/toast.plan.ts');
const { remaining, timeLeft } = await load('components/ui/progress.plan.ts');

const view = { w: 1000, h: 800 };
const anchor = { left: 100, top: 100, right: 180, bottom: 130, width: 80, height: 30 };

test('a popover opens under what it belongs to, lined up with its start, and on the side with room when there is none', () => {
  assert.deepEqual(beside(anchor, { w: 200, h: 120 }, view), { left: 100, top: 136, side: 'bottom' });
  assert.deepEqual(beside(anchor, { w: 200, h: 120 }, view, { align: 'end' }), { left: 8, top: 136, side: 'bottom' }, 'lined up with its end, held inside the window');
  const low = { left: 100, top: 720, right: 180, bottom: 750, width: 80, height: 30 };
  assert.deepEqual(beside(low, { w: 200, h: 120 }, view), { left: 100, top: 594, side: 'top' }, 'no room under it: above');
  assert.deepEqual(beside(anchor, { w: 200, h: 120 }, view, { side: 'right' }), { left: 186, top: 100, side: 'right' });
  const edge = { left: 900, top: 100, right: 980, bottom: 130, width: 80, height: 30 };
  assert.deepEqual(beside(edge, { w: 200, h: 120 }, view), { left: 792, top: 136, side: 'bottom' }, 'kept 8 px inside the right edge');
});

test('a toast stays long enough to be read, longer when it offers something to do, and never for ever unless asked', () => {
  assert.equal(lifetime({ text: 'Saved' }), 4000, 'a word: the shortest stay');
  assert.ok(lifetime({ text: 'The backup was written to backups/finstats-2026-10-05.jsonl.gz and is 412 MB' }) > 6000, 'a sentence: as long as it takes to read');
  assert.equal(lifetime({ text: 'x'.repeat(2000) }), 10000, 'never past ten seconds');
  assert.equal(lifetime({ text: 'Removed', action: 'Undo' }), 7000, 'something to do: time to do it');
  assert.equal(lifetime({ text: 'Lost the connection', sticky: true }), Infinity, 'one that waits to be closed');
});

test('a few toasts are shown at once, the newest first; the rest wait their turn', () => {
  const list = [1, 2, 3, 4, 5].map((id) => ({ id }));
  assert.deepEqual(shown(list, 3).map((t) => t.id), [5, 4, 3]);
  assert.deepEqual(shown(list.slice(0, 2), 3).map((t) => t.id), [2, 1]);
});

test('the time left is worked out from the rate so far, and said in words a person uses', () => {
  assert.equal(remaining({ fraction: 0.25, elapsed: 60 }), 180);
  assert.equal(remaining({ fraction: 0, elapsed: 60 }), null, 'nothing done yet: no rate, no guess');
  assert.equal(remaining({ fraction: 1, elapsed: 60 }), 0);
  assert.equal(timeLeft(null), null);
  assert.equal(timeLeft(0), 'done');
  assert.equal(timeLeft(8), 'a few seconds left');
  assert.equal(timeLeft(45), 'under a minute left');
  assert.equal(timeLeft(150), 'about 3 minutes left');
  assert.equal(timeLeft(3 * 3600 + 20 * 60), 'about 3 hours 20 minutes left');
});

test('a box with room on neither side stays inside the window, over what it belongs to rather than off the screen', () => {
  const middle = { left: 100, top: 300, right: 180, bottom: 330, width: 80, height: 30 };
  assert.deepEqual(beside(middle, { w: 200, h: 600 }, view), { left: 100, top: 192, side: 'bottom' });
  assert.deepEqual(beside(middle, { w: 200, h: 900 }, view), { left: 100, top: 8, side: 'bottom' }, 'taller than the window: from its top');
});

test('lined up with whichever edge has room: the start, or the end near the window’s right edge', () => {
  const box = { w: 600, h: 120 };
  assert.equal(beside(anchor, box, view, { align: 'fit' }).left, 100);
  assert.equal(beside({ ...anchor, left: 700, right: 980 }, box, view, { align: 'fit' }).left, 380, 'its right edge under the other’s');
  assert.equal(beside({ ...anchor, left: 500, right: 580 }, box, view, { align: 'fit' }).left, 392, 'no room for either: inside the window');
});
