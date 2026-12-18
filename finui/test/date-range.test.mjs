// The range picker on a page: presets and Custom as one radio group, and the panel Custom opens, where fields, calendar and
// slider hold one draft and nothing is sent until Apply. Where it stands and how it looks is for a browser.
// node --test test/
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { click, document, pointer, press, runtime, settle, type, window } from './render.mjs';

const PRESETS = [{ value: 7, label: '7d' }, { value: 30, label: '30d' }, { value: 0, label: 'All' }];
const OCTOBER = { from: '2026-10-01', to: '2026-10-31' };
const jsdomMedia = window.matchMedia;
/** A window this wide: what its media queries answer. */
const wide = (px) => {
  const answer = (query) => {
    const [, side, at] = /\((min|max)-width: (\d+)px\)/.exec(query) ?? [];
    return side ? (side === 'min' ? px >= at : px <= at) : false;
  };
  window.matchMedia = globalThis.matchMedia = (query) => ({ ...jsdomMedia(query), matches: answer(query) });
};

let view = null;
afterEach(async () => { view?.unmount(); view = null; document.body.replaceChildren(); wide(1440); });

async function make(props = {}, on = 'preact') {
  const { mount, ui, h } = await runtime(on);
  const sent = [];
  const draw = (value) => h(ui.RangePicker, {
    label: 'Time range', presets: PRESETS, customBefore: 0, min: '2026-01-01', max: '2026-12-17', value,
    onChange: (next) => { sent.push(next); view.render(draw(next)); }, ...props,
  });
  view = await mount(draw(props.value ?? 30));
  return { sent };
}
const options = () => [...document.querySelectorAll('[role=radio]')];
const custom = () => document.querySelector('.fui-segmented__option--icon');
const panel = () => document.querySelector('.fui-date-range');
const fields = () => [...panel().querySelectorAll('input')];
const fieldsSay = () => fields().map((input) => input.value);
const thumbs = () => [...panel().querySelectorAll('[role=slider]')].map((thumb) => thumb.getAttribute('aria-valuetext'));
const ends = () => [...panel().querySelectorAll('td[aria-selected=true] [data-day]')].map((day) => day.dataset.day);
const day = (key) => panel().querySelector(`[data-day="${key}"]`);
const said = () => panel().querySelector('.fui-date-range__said').textContent;
const button = (words) => [...panel().querySelectorAll('button')].find((b) => b.textContent === words);

test('Custom stands among the presets, says the days while some are chosen, and opens a dialog', async () => {
  await make();
  assert.deepEqual(options().map((o) => o.textContent), ['7d', '30d', 'Custom', 'All']);
  assert.deepEqual(options().map((o) => o.getAttribute('aria-checked')), ['false', 'true', 'false', 'false']);
  assert.equal(custom().getAttribute('aria-haspopup'), 'dialog');
  assert.equal(custom().getAttribute('aria-expanded'), 'false');
  assert.equal(options()[0].getAttribute('aria-haspopup'), null);
  view.unmount();

  await make({ value: { from: '2025-10-01', to: '2025-10-31' }, customBefore: undefined });
  assert.equal(options().at(-1), custom(), 'at the end unless told otherwise');
  assert.match(custom().textContent, /^1\s?–\s?31 Oct 2025$/);
  assert.match(custom().title, /^1\s?–\s?31 October 2025$/);
  assert.equal(custom().getAttribute('aria-checked'), 'true');
});

test('an arrow stops at Custom and changes nothing; the next goes on from it', async () => {
  const { sent } = await make();
  options()[1].focus();
  await press('ArrowRight');
  assert.equal(document.activeElement, custom());
  assert.equal(panel(), null);
  assert.deepEqual(sent, []);
  assert.equal(custom().tabIndex, 0, 'the one in the tab order while it has the focus');
  await press('ArrowRight');
  assert.deepEqual(sent, [0], 'All, past it');
  assert.equal(document.activeElement.textContent, 'All');
  await press('ArrowLeft');
  assert.equal(document.activeElement, custom());
  document.activeElement.blur();
  await settle();
  assert.deepEqual(options().map((o) => o.tabIndex), [-1, -1, -1, 0], 'left, the chosen one is the way in again');
});

for (const on of ['preact', 'react']) {
  test(`fields, calendar and slider show one draft, and Apply alone sends it (${on})`, async () => {
    let opened = 0;
    const { sent } = await make({ onOpen: () => { opened += 1; } }, on);
    await click(custom());
    assert.equal(opened, 1);
    assert.equal(custom().getAttribute('aria-expanded'), 'true');
    assert.equal(document.getElementById(custom().getAttribute('aria-controls')).getAttribute('role'), 'dialog');
    assert.equal(document.activeElement, fields()[0]);
    const agree = (...days) => { assert.deepEqual(fieldsSay(), days); assert.deepEqual(thumbs(), days); };
    agree('18 Nov 2026', '17 Dec 2026');
    assert.equal(said(), '30 days');
    assert.deepEqual(ends(), ['2026-11-18', '2026-12-17']);

    await type(fields()[0], '2026-06-03');
    assert.deepEqual(ends(), ['2026-11-18', '2026-12-17'], 'nothing read while it is typed');
    fields()[1].focus();
    await settle();
    agree('3 Jun 2026', '17 Dec 2026');
    assert.deepEqual(ends(), ['2026-06-03'], 'the calendar has turned to it');

    await click(day('2026-06-10'));
    assert.deepEqual(fieldsSay(), ['10 Jun 2026', '']);
    assert.equal(said(), 'Now choose the last day.');
    await click(day('2026-07-02'));
    agree('10 Jun 2026', '2 Jul 2026');
    assert.equal(said(), '23 days');

    await press('ArrowRight', { on: panel().querySelectorAll('[role=slider]')[1] });
    agree('10 Jun 2026', '3 Jul 2026');
    assert.deepEqual(ends(), ['2026-06-10', '2026-07-03']);
    assert.deepEqual(sent, []);

    await click(button('Apply'));
    assert.deepEqual(sent, [{ from: '2026-06-10', to: '2026-07-03' }]);
    assert.equal(panel(), null);
    assert.equal(document.activeElement, custom());
    assert.match(custom().textContent, /^10 Jun\s?–\s?3 Jul$/);
  });
}

test('Cancel, Esc, a press outside and Custom again leave everything as it was', async () => {
  const { sent } = await make({ value: OCTOBER });
  const ways = {
    Cancel: () => click(button('Cancel')),
    Esc: () => press('Escape'),
    'a press outside': () => pointer(document.body, 'pointerdown'),
    'Custom again': async () => { await pointer(custom(), 'pointerdown'); await click(custom()); },
  };
  for (const [way, leave] of Object.entries(ways)) {
    await click(custom());
    assert.deepEqual(fieldsSay(), ['1 Oct 2026', '31 Oct 2026'], `before ${way}, what is chosen`);
    await type(fields()[0], '2026-09-01');
    await leave();
    assert.equal(panel(), null, way);
    assert.equal(document.activeElement, custom(), `${way}: the focus is back`);
  }
  assert.deepEqual(sent, []);
  await click(custom());
  await click(options()[0]);
  assert.deepEqual(sent, [7], 'a preset is still one press away');
});

test('what cannot be taken stays in its field with the reason, and Apply goes to it', async () => {
  const { sent } = await make({ value: OCTOBER });
  await click(custom());
  const [from, to] = fields();
  const wrong = async (field, text, why) => {
    await type(field, text);
    await press('Enter', { on: field });
    assert.match(said(), why);
    assert.equal(field.getAttribute('aria-invalid'), 'true');
    assert.equal(field.value, text);
  };
  await wrong(to, 'soon', /^That is not a day\. Try 5 Oct 2026/);
  await wrong(to, '2027-05-01', /^That day is outside/);
  await wrong(to, '2026-09-30', /^The last day cannot be before the first\.$/);
  from.focus();
  await click(button('Apply'));
  assert.equal(document.activeElement, to);
  assert.deepEqual(sent, []);
  await click(day('2026-10-05'));
  assert.equal(to.getAttribute('aria-invalid'), null, 'a day pressed puts it right');

  await type(from, '5.9.2026');
  await type(to, '9.9.2026');
  const enter = await press('Enter', { on: to });
  assert.equal(enter.defaultPrevented, true, 'or it would press Custom too, which has the focus by then');
  assert.deepEqual(sent, [{ from: '2026-09-05', to: '2026-09-09' }], 'Enter reads both and applies');
});

test('a slider only with a history longer than a week, ranges lately used as far as there are days', async () => {
  await make({ min: undefined });
  await click(custom());
  assert.deepEqual(thumbs(), []);
  await press('Escape');
  view.unmount();

  const { sent } = await make({ recent: [{ from: '2025-12-20', to: '2026-01-02' }, OCTOBER, { from: '2024-01-01', to: '2024-02-01' }] });
  await click(custom());
  const recent = [...panel().querySelectorAll('.fui-date-range__recent button')];
  assert.equal(recent.length, 2, 'one from before the first day is no use');
  await click(recent[0]);
  assert.deepEqual(fieldsSay(), ['1 Jan 2026', '2 Jan 2026']);
  assert.deepEqual(sent, []);
});

test('its own words for days: what format writes, parse reads', async () => {
  const { sent } = await make({ value: OCTOBER, format: (key) => key.replaceAll('-', '/'), parse: (text) => (/^\d{4}\/\d\d\/\d\d$/.test(text) ? text.replaceAll('/', '-') : null) });
  await click(custom());
  assert.deepEqual(fieldsSay(), ['2026/10/01', '2026/10/31']);
  await type(fields()[0], '2026/10/02');
  await press('Enter', { on: fields()[0] });
  assert.deepEqual(sent, [{ from: '2026-10-02', to: '2026-10-31' }]);
});

test('on a phone the panel is a sheet with one month, and Tab stays in it', async () => {
  wide(390);
  const { sent } = await make({ value: OCTOBER });
  await click(custom());
  const sheet = document.querySelector('.fui-sheet');
  assert.equal(sheet.getAttribute('aria-label'), 'Custom range');
  assert.equal(document.activeElement, sheet, 'no keyboard over it until a field is pressed');
  assert.equal(panel().querySelectorAll('table').length, 1);
  assert.equal(panel().querySelectorAll('tbody tr').length, 6);
  assert.equal(document.querySelector('.fui-popover'), null);
  button('Apply').focus();
  await press('Tab');
  assert.equal(document.activeElement, sheet.querySelector('.fui-sheet__grab'));
  await type(fields()[1], '2026-10-20');
  await click(button('Apply'));
  assert.deepEqual(sent, [{ from: '2026-10-01', to: '2026-10-20' }]);
  assert.equal(document.activeElement, custom());
});

test('Tab goes round inside the panel of a wide window too', async () => {
  await make();
  await click(custom());
  button('Apply').focus();
  await press('Tab');
  assert.equal(document.activeElement.closest('.fui-date-range__box')?.contains(button('Apply')), true);
});

test('the first day may be learnt once the panel is open: what nobody has touched starts from it, what somebody has stays', async () => {
  const { mount, ui, h } = await runtime();
  const draw = (min) => h(ui.RangePicker, { label: 'Time range', presets: PRESETS, value: 0, max: '2026-12-17', min, onChange() {} });
  view = await mount(draw());
  await click(custom());
  assert.deepEqual(fieldsSay(), ['18 Nov 2026', '17 Dec 2026']);
  fields()[1].focus();
  await settle();
  await view.render(draw('2026-01-01'));
  assert.deepEqual(fieldsSay(), ['1 Jan 2026', '17 Dec 2026']);
  assert.deepEqual(thumbs(), ['1 Jan 2026', '17 Dec 2026']);
  await click(day('2026-01-20'));
  await view.render(draw('2025-06-01'));
  assert.deepEqual(fieldsSay(), ['20 Jan 2026', '']);
});
