// The rules of a range of days, apart from any page: the days a preset covers, what the panel starts from, how a typed
// day is read and why it is refused, and how a span is said. Pure, so held here; date-range.test.mjs plays the panel.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './files.mjs';
const { clamped, countDays, drafted, retyped, settle, spanWords, startingSpan } = await load('components/ui/date-range.plan.ts');
const { readDay, parseDay } = await load('components/ui/date-picker.plan.ts');
const { showing, weeks, within } = await load('components/ui/calendar.dates.ts');

const october = { from: '2026-10-01', to: '2026-10-31' };

test('both days are counted, and a clock change is no day', () => {
  assert.equal(countDays(october), 31);
  assert.equal(countDays({ from: '2026-10-05', to: '2026-10-05' }), 1);
  assert.equal(countDays({ from: '2026-03-28', to: '2026-03-30' }), 3);
  assert.equal(countDays({ from: '2025-12-31', to: '2026-01-01' }), 2);
});

test('a span is kept between the first day there is and the last', () => {
  assert.deepEqual(clamped(october, { min: '2026-10-10', max: '2026-10-20' }), { from: '2026-10-10', to: '2026-10-20' });
  assert.deepEqual(clamped(october, { max: '2027-01-01' }), october);
  assert.deepEqual(clamped(october, { min: '2026-11-05', max: '2026-12-01' }), { from: '2026-11-05', to: '2026-11-05' }, 'wholly before it: its first day');
});

test('the panel starts from the span there is, the days a preset covers, the whole history, or the last 30 days', () => {
  const limits = { min: '2024-01-01', max: '2026-12-17' };
  assert.deepEqual(startingSpan(october, limits), october);
  assert.deepEqual(startingSpan(7, limits), { from: '2026-12-11', to: '2026-12-17' }, 'seven days, the last one included');
  assert.deepEqual(startingSpan(1, limits), { from: '2026-12-17', to: '2026-12-17' });
  assert.deepEqual(startingSpan(365, { min: '2026-12-01', max: '2026-12-17' }), { from: '2026-12-01', to: '2026-12-17' }, 'not before there was anything');
  for (const all of [0, 'all', -7, 1.5]) assert.deepEqual(startingSpan(all, limits), { from: '2024-01-01', to: '2026-12-17' }, `${all} is no number of days`);
  assert.deepEqual(startingSpan(0, { max: '2026-12-17' }), { from: '2026-11-18', to: '2026-12-17' }, 'no first day known: the last 30');
});

test('a typed day is read in its words, and what is wrong with it has a name', () => {
  assert.deepEqual(readDay('5 Oct 2026'), { day: '2026-10-05' });
  assert.deepEqual(readDay('soon'), { wrong: 'not_a_day' });
  assert.deepEqual(readDay(' '), { wrong: 'not_a_day' });
  assert.deepEqual(readDay('2026-10-05', { min: '2026-10-06' }), { wrong: 'outside' });
  assert.deepEqual(readDay('the fifth', { parse: (text) => (text === 'the fifth' ? '2026-10-05' : null) }), { day: '2026-10-05' });
});

const read = (text) => readDay(text, { min: '2024-01-01', max: '2026-12-17' });

test('what was typed becomes the draft once it is read, and what is no day stays in its field with the reason', () => {
  const typed = retyped(retyped(drafted(october), 'from', '2026-09-28'), 'to', '4.10.2026');
  assert.equal(typed.from, '2026-10-01', 'nothing is read while it is typed');
  assert.deepEqual(settle(typed, read), drafted({ from: '2026-09-28', to: '2026-10-04' }));
  assert.deepEqual(settle(retyped(drafted(october), 'from', 'soon'), read), { ...october, typed: { from: 'soon' }, wrong: { from: 'not_a_day' } });
  assert.equal(settle(retyped(drafted(october), 'to', '2027-01-01'), read).wrong.to, 'outside');
  assert.deepEqual(settle(drafted(october), read), drafted(october), 'nothing typed, nothing read');
});

test('a last day before the first is refused; a first day after the last starts again, as on the calendar', () => {
  const refused = settle(retyped(drafted(october), 'to', '2026-09-01'), read);
  assert.deepEqual(refused, { ...october, typed: { to: '2026-09-01' }, wrong: { to: 'wrong_way' } });
  assert.deepEqual(settle(retyped(refused, 'from', '2026-08-01'), read), drafted({ from: '2026-08-01', to: '2026-09-01' }), 'an earlier first day puts it right');
  assert.deepEqual(settle(retyped(drafted(october), 'from', '2026-11-05'), read), drafted({ from: '2026-11-05', to: null }));
});

test('a span is said briefly, with its year when it is not this one, and in full', () => {
  const said = (span, language = 'en-GB', form = 'short') => spanWords(span, { language, form, today: '2026-12-17' }).replace(/\s*–\s*/, '–');   // the room round its dash is the language's, and Intl's
  assert.equal(said(october), '1–31 Oct');
  assert.equal(said({ from: '2026-09-28', to: '2026-10-04' }), '28 Sept–4 Oct');
  assert.equal(said({ from: '2025-10-01', to: '2025-10-31' }), '1–31 Oct 2025');
  assert.equal(said({ from: '2025-12-28', to: '2026-01-04' }), '28 Dec 2025–4 Jan 2026');
  assert.equal(said({ from: '2026-10-05', to: '2026-10-05' }), '5 Oct', 'one day is one day');
  assert.equal(said(october, 'nb-NO'), '1.–31. okt.');
  assert.equal(said(october, 'en-GB', 'full'), '1–31 October 2026');
});

test('a calendar of one or two months turns no further than it has to', () => {
  const last = { max: '2026-12-17' };
  assert.equal(showing('2026-10-01', '2026-10-20', 2), '2026-10-01', 'there already');
  assert.equal(showing('2026-10-01', '2026-11-20', 2), '2026-10-01', 'there too, on the right');
  assert.equal(showing('2026-10-01', '2026-08-20', 2), '2026-08-01', 'earlier: on the left');
  assert.equal(showing('2026-10-01', '2027-02-20', 2), '2027-01-01', 'later: on the right');
  assert.equal(showing('2026-10-01', '2026-12-20', 1), '2026-12-01');
  assert.equal(showing('2026-12-01', '2026-12-11', 2, last), '2026-11-01', 'no month of days there are not');
});

test('a calendar can keep six weeks whatever the month, and a day is kept inside its limits', () => {
  assert.equal(weeks('2026-10-01').length, 5);
  assert.equal(weeks('2026-10-01', 1, 6).length, 6);
  assert.equal(weeks('2026-10-01', 1, 6)[5][0].key, '2026-11-02');
  assert.equal(within('2026-12-30', { max: '2026-12-17' }), '2026-12-17');
  assert.equal(within('2026-01-01', { min: '2026-01-09' }), '2026-01-09');
  assert.equal(within('2026-06-01', {}), '2026-06-01');
  assert.equal(parseDay('28 Sept 2026'), '2026-09-28', 'as British English writes it');
});
