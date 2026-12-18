// The jump bar: the place a page is at between two arrows, and every place in a sheet. What it says, what it asks for and in
// which order; how it looks is for a browser.
// node --test test/
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { css } from './files.mjs';
import { click, document, runtime, sleep } from './render.mjs';

const { mount, ui, h } = await runtime();
const GROUPS = [
  { title: 'Quieter nights', items: [{ key: 'c', label: 'v3', note: '1 May', mark: 'Running now' }, { key: 'b', label: 'v2', note: '1 April' }] },
  { title: 'The first', items: [{ key: 'a', label: 'v1' }] },
];
let view = null;
afterEach(async () => { view?.unmount(); view = null; document.body.replaceChildren(); });
async function make(props = {}) {
  const asked = [];
  view = await mount(h(ui.JumpBar, { label: 'Versions', groups: GROUPS, onChange: (key) => asked.push(key), ...props }));
  const [newer, older] = view.root.querySelectorAll('.fui-jump-bar__step');
  return { asked, newer, older, open: view.root.querySelector('.fui-jump-bar__open') };
}
const said = (open, what = 'label') => open.querySelector(`.fui-jump-bar__${what}`).textContent;
const rows = () => [...document.querySelectorAll('.fui-jump-bar__row')];

test('it stands at the value it was given, or at the first, and its arrows stop at the ends', async () => {
  const { newer, older, open, asked } = await make({ value: 'c' });
  assert.equal(said(open), 'v3');
  assert.equal(said(open, 'note'), '1 May');
  assert.equal(open.getAttribute('aria-label'), 'Versions: v3');
  assert.equal(open.getAttribute('aria-haspopup'), 'dialog');
  assert.deepEqual([newer.getAttribute('aria-label'), older.getAttribute('aria-label')], ['Previous', 'Next']);
  assert.deepEqual([newer.disabled, older.disabled], [true, false]);
  await view.render(h(ui.JumpBar, { label: 'Versions', groups: GROUPS, onChange: (key) => asked.push(key), value: 'a' }));
  assert.deepEqual([newer.disabled, older.disabled], [false, true]);
  assert.equal(said(open, 'note'), '', 'nothing left of the one before');
  assert.deepEqual(asked, [], 'moved by the page, it asks for nothing');
  view.unmount();
  assert.equal(said((await make()).open), 'v3', 'told nothing, the first');
});

test('an arrow goes one on, across the groups, and the bar shows it', async () => {
  const { asked, newer, older, open } = await make({ defaultValue: 'b' });
  const shown = [];
  for (const arrow of [older, newer, newer]) { await click(arrow); shown.push(said(open)); }
  assert.deepEqual(asked, ['a', 'b', 'c']);
  assert.deepEqual(shown, ['v1', 'v2', 'v3']);
});

test('the one it is at opens every one, marked where it stands; a row closes the list and asks', async () => {
  const { asked, open } = await make({ defaultValue: 'b' });
  await click(open);
  assert.deepEqual(rows().map((r) => r.textContent), ['v3Running now1 May', 'v21 April', 'v1']);
  assert.equal(document.querySelectorAll('.fui-jump-bar__group').length, 2);
  const here = rows().filter((r) => r.classList.contains('is-at'));
  assert.equal(here.length, 1);
  assert.equal(here[0].getAttribute('aria-current'), 'true');
  await click(open);
  assert.equal(document.querySelectorAll('.fui-sheet__layer').length, 1, 'one list, however often it is pressed');
  await click(rows()[2]);
  assert.deepEqual(asked, ['a']);
  assert.ok(!document.querySelector('.fui-sheet__layer').classList.contains('is-open'), 'closed as it asks');
  assert.equal(said(open), 'v1');
  await sleep(360);
  assert.equal(rows().length, 0);
});

test('a note and a mark may be drawn: in the bar and in the list, each its own', async () => {
  const { open } = await make({ groups: [{ items: [{ key: 'x', label: 'v9', note: h('b', {}, 'today') }] }], defaultOpen: true });
  assert.equal(open.querySelector('b').textContent, 'today');
  assert.equal(rows()[0].querySelector('b').textContent, 'today');
});

test('nothing to jump to: nothing to press', async () => {
  const { newer, older, open } = await make({ groups: [] });
  assert.deepEqual([newer.disabled, older.disabled, open.disabled], [true, true, true]);
});

test('the row it is at is marked as a menu marks its page: a preset may do it with the edge alone', () => {
  assert.match(css('components/ui/jump-bar.css'), /\.fui-jump-bar__row\.is-at \{[^}]*var\(--selected-bg\)[^}]*var\(--selected-edge\)/);
});
