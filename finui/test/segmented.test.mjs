// A row of choices as a radio group: what it keeps in view, and an option that opens something instead of being chosen.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, click, press, runtime, settle } from './render.mjs';

const { mount, ui, h } = await runtime();
const OPTIONS = ['7d', '30d', 'All'].map((label) => ({ value: label, label }));

test('in a row wider than its room the chosen one is kept in view, and the page is not scrolled for it', async () => {
  const draw = (value) => h(ui.Segmented, { label: 'Range', options: OPTIONS, value });
  const view = await mount(draw('7d'));
  const row = view.root.querySelector('[role=radiogroup]');
  const [first, , last] = row.querySelectorAll('button');
  at(row, { left: 0, width: 100 });
  at(first, { left: 2, width: 40 });
  at(last, { left: 90, width: 60 });
  await view.render(draw('All'));
  assert.equal(row.scrollLeft, 50);
  at(first, { left: -48, width: 40 });
  await view.render(draw('7d'));
  assert.equal(row.scrollLeft, 2);
  view.unmount();
});

test('plain options are drawn as they always were, and one that opens something is pressed, never chosen', async () => {
  const opened = [], chosen = [];
  const more = { value: 'more', label: 'More', icon: h('i'), opens: { open: false, onOpen: (button) => opened.push(button.textContent) } };
  const view = await mount(h(ui.Segmented, { label: 'Range', options: [...OPTIONS, more], defaultValue: 'All', onChange: (value) => chosen.push(value) }));
  const buttons = [...view.root.querySelectorAll('button')];
  assert.deepEqual([...buttons[0].attributes].map((a) => a.name).sort(), ['aria-checked', 'class', 'role', 'tabindex', 'type']);
  assert.equal(buttons[0].className, 'fui-segmented__option');
  await click(buttons[3]);
  buttons[2].focus();
  await settle();
  await press('ArrowRight');
  assert.deepEqual([opened, chosen], [['More'], []]);
  assert.equal(buttons[2].getAttribute('aria-checked'), 'true');
  view.unmount();
});
