// The rules of FinUI's form inputs, apart from any page: where a slider lands and how its keys move it, what a number
// stepper accepts, how typed words become tags, how a pasted code fills its boxes, which files a drop takes and how it
// says their size, and how a typed day is read. Pure, so held here; the QA stage plays each in the gallery.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './files.mjs';
const { snap, fraction, fromPointer, keyed, nearest } = await load('components/ui/slider.plan.ts');
const { clamp, parseNumber, stepBy } = await load('components/ui/number-stepper.plan.ts');
const { addTags } = await load('components/ui/tag-input.plan.ts');
const { spread } = await load('components/ui/otp.plan.ts');
const { accepts, fileSize } = await load('components/ui/file-drop.plan.ts');
const { parseDay } = await load('components/ui/date-picker.plan.ts');

const range = { min: 0, max: 100, step: 5 };

test('a slider lands on its steps, inside its ends, and says where it is as a fraction', () => {
  assert.equal(snap(42, range), 40);
  assert.equal(snap(43, range), 45);
  assert.equal(snap(-8, range), 0);
  assert.equal(snap(140, range), 100);
  assert.equal(snap(0.35, { min: 0, max: 1, step: 0.1 }), 0.4, 'no float dust: 0.30000000000000004 is 0.3');
  assert.equal(fraction(25, range), 0.25);
  assert.equal(fraction(10, { min: 10, max: 10, step: 1 }), 0, 'a slider with no room says 0');
});

test('a pointer on the track is a value; the keys move it a step, a page, or to an end', () => {
  const rect = { left: 100, width: 200 };
  assert.equal(fromPointer(150, rect, range), 25);
  assert.equal(fromPointer(0, rect, range), 0, 'left of the track: the start');
  assert.equal(keyed(50, 'ArrowRight', range), 55);
  assert.equal(keyed(50, 'ArrowDown', range), 45);
  assert.equal(keyed(50, 'PageUp', range), 60, 'a page is a tenth of the track, at least a step');
  assert.equal(keyed(50, 'PageDown', range), 40);
  assert.equal(keyed(50, 'Home', range), 0);
  assert.equal(keyed(50, 'End', range), 100);
  assert.equal(keyed(50, 'a', range), null, 'any other key is not the slider’s');
});

test('two thumbs: a press moves the nearer one, and on a tie the one that can move that way', () => {
  assert.equal(nearest([20, 80], 30), 0);
  assert.equal(nearest([20, 80], 70), 1);
  assert.equal(nearest([50, 50], 60), 1, 'stacked: rightwards is the upper thumb');
  assert.equal(nearest([50, 50], 40), 0);
});

test('a number stepper clamps, steps and reads what was typed, a comma as a point', () => {
  const o = { min: 1, max: 10, step: 1 };
  assert.equal(stepBy(3, 1, o), 4);
  assert.equal(stepBy(10, 1, o), 10, 'not past its end');
  assert.equal(stepBy(1, -1, o), 1);
  assert.equal(clamp(0, o), 1);
  assert.equal(parseNumber('2,5'), 2.5);
  assert.equal(parseNumber(' 7 '), 7);
  assert.equal(parseNumber('seven'), null);
  assert.equal(stepBy(0.1, 1, { min: 0, max: 1, step: 0.1 }), 0.2, 'no float dust');
});

test('words become tags: split at commas and new lines, trimmed, each once whatever its case, up to a limit', () => {
  assert.deepEqual(addTags([], 'Drama, Comedy,  Sci-Fi '), ['Drama', 'Comedy', 'Sci-Fi']);
  assert.deepEqual(addTags(['Drama'], 'drama\nThriller'), ['Drama', 'Thriller'], 'Drama is there already');
  assert.deepEqual(addTags(['A', 'B'], 'C, D', { max: 3 }), ['A', 'B', 'C'], 'no more than max');
  assert.deepEqual(addTags(['A'], ' ,  , '), ['A'], 'nothing but separators adds nothing');
});

test('a pasted code fills the boxes from the one it was pasted into, keeping only what a box takes', () => {
  assert.deepEqual(spread(['', '', '', '', '', ''], 0, '123456', 6), ['1', '2', '3', '4', '5', '6']);
  assert.deepEqual(spread(['', '', '', '', '', ''], 0, '12-34 56', 6), ['1', '2', '3', '4', '5', '6'], 'what is not a digit is left out');
  assert.deepEqual(spread(['9', '', '', '', '', ''], 1, '87', 6), ['9', '8', '7', '', '', '']);
  assert.deepEqual(spread(['', '', '', ''], 2, '123456', 4), ['', '', '1', '2'], 'what does not fit is dropped');
  assert.deepEqual(spread(['', '', ''], 0, 'aB3', 3, /[0-9a-z]/i), ['a', 'B', '3'], 'a code of letters too');
});

test('a drop takes what it accepts (an extension or a type, a family of types) and says sizes as people read them', () => {
  assert.equal(accepts({ name: 'Big Buck Bunny.mkv', type: 'video/x-matroska' }, '.mkv,.mp4'), true);
  assert.equal(accepts({ name: 'BACKUP.JSONL.GZ', type: '' }, '.jsonl.gz'), true, 'any case, a double extension');
  assert.equal(accepts({ name: 'poster.png', type: 'image/png' }, 'image/*'), true);
  assert.equal(accepts({ name: 'notes.txt', type: 'text/plain' }, 'image/*,.mkv'), false);
  assert.equal(accepts({ name: 'anything', type: '' }, ''), true, 'nothing said: everything');
  assert.equal(fileSize(0), '0 B');
  assert.equal(fileSize(1536), '1.5 KB');
  assert.equal(fileSize(4.1 * 1024 ** 3), '4.1 GB');
  assert.equal(fileSize(850 * 1024 ** 2), '850 MB');
});

test('a typed day is read in the ways people write one, and nothing that is not a day', () => {
  assert.equal(parseDay('2026-10-05'), '2026-10-05');
  assert.equal(parseDay('5.10.2026'), '2026-10-05');
  assert.equal(parseDay('05/10/2026'), '2026-10-05', 'day first, as most of the world writes it');
  assert.equal(parseDay('5 October 2026'), '2026-10-05');
  assert.equal(parseDay('Oct 5, 2026'), '2026-10-05');
  assert.equal(parseDay('31.02.2026'), null, 'no 31 February');
  assert.equal(parseDay('tomorrow'), null);
  assert.equal(parseDay(''), null);
});
