// The bottom sheet: its rules (when it goes, where its body starts), and what opening, dragging and closing one do, held
// on a page of jsdom's. How it looks and slides is for a browser.
// node --test test/
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { css, load, read } from './files.mjs';
import { at, click, document, pointer, press, runtime, settle, sleep, stillness, window } from './render.mjs';

const { letGo, speed, startAt } = await load('components/ui/sheet.plan.ts');
const { mount, ui, modules, h, useState } = await runtime();
const { useSheetDrag, SheetHandle } = modules.sheet;
/** As long as a sheet takes to slide away, and a little. */
const GONE = 360;

const layer = () => document.querySelector('.fui-sheet__layer');
const part = (cls) => document.querySelector(`.${cls}`);

/** A page with a button that opens a sheet. */
function Page({ onClose, children = 'x', ...sheet }) {
  const [open, setOpen] = useState(false);
  return h('div', {}, h('button', { id: 'opener', onClick: () => setOpen(true) }, 'Open'),
    h(ui.Sheet, { title: 'Versions', ...sheet, open, onClose: () => { setOpen(false); onClose?.(); } }, children));
}
let view = null;
async function opened(props) {
  view = await mount(h(Page, props));
  const opener = document.getElementById('opener');
  opener.focus();
  await click(opener);
  return opener;
}
afterEach(() => { view?.unmount(); view = null; stillness(false); });

test('a sheet let go goes only when flicked down or left more than half its height below its place', () => {
  assert.equal(letGo(80, 600, 0), 'stay', 'a little down and let go at rest');
  assert.equal(letGo(290, 600, 0.1), 'stay', 'not yet half');
  assert.equal(letGo(310, 600, 0), 'away', 'past half, at rest');
  assert.equal(letGo(80, 600, 0.9), 'away', 'a flick');
  assert.equal(letGo(10, 600, 0.9), 'stay', 'a twitch of the finger is no flick');
  assert.equal(letGo(400, 600, -0.6), 'stay', 'past half, but thrown back up');
  assert.equal(letGo(-200, 600, 0), 'stay', 'up is never away');
});

test('the speed a finger lets go with is that of its last moment: held still first, it is none', () => {
  const moves = [{ y: 100, t: 0 }, { y: 140, t: 40 }, { y: 180, t: 80 }];
  assert.equal(speed(moves, 80), 1);
  assert.equal(speed(moves, 400), 0, 'held still before it let go');
  assert.equal(speed([{ y: 0, t: 0 }, { y: 500, t: 500 }, { y: 500, t: 560 }, { y: 500, t: 640 }], 640), 0, 'fast long ago does not count');
  assert.equal(speed([], 10), 0);
  assert.equal(speed([{ y: 5, t: 10 }], 10), 0);
});

test('the body starts with what it was told to show in the middle, and never above its top', () => {
  assert.equal(startAt({ top: 1000, height: 40 }, 400), 820);
  assert.equal(startAt({ top: 100, height: 40 }, 400), 0);
  assert.equal(startAt({ top: 1000, height: 600 }, 400), 1000, 'taller than the body: from its top');
});

test('one copy of when a sheet goes: the phone menu is dragged by the sheet’s own hook', () => {
  const menu = read('components/ui/mobile-nav.tsx');
  assert.match(menu, /import \{[^}]*\buseSheetDrag\b[^}]*\} from '\.\/sheet'/);
  assert.doesNotMatch(menu + read('components/ui/mobile-nav.plan.ts'), /onPointerMove|pointermove|\bletGo\b/, 'mobile-nav has no drag of its own');
});

// ---- the handle

/** A sheet 600 px high that says what its handle answers. */
function Dragged({ said, up }) {
  const sheet = { current: null };
  const drag = useSheetDrag(Dragged.ref ??= sheet, { onTap: () => said.push('tap'), onDown: () => said.push('down'), ...(up && { onUp: () => said.push('up') }) });
  return h('div', { ref: (el) => { Dragged.ref.current = el; if (el) at(el, { height: 600 }); }, id: 'dragged', className: drag.className || '', style: drag.style }, h(SheetHandle, drag.handle));
}
/** A finger down at 0, at each [y, ms] in turn, and let go where it was. */
async function drag(moves, end = 'pointerup') {
  const grip = part('fui-sheet__grab');
  await pointer(grip, 'pointerdown', { clientY: 0, at: 0 });
  for (const [y, t] of moves) await pointer(grip, 'pointermove', { clientY: y, at: t });
  const [y, t] = moves.at(-1) ?? [0, 0];
  return () => pointer(grip, end, { clientY: y, at: t });
}

test('the handle: a tap, a flick and a long drag answer; a short one and a cancelled touch do not', async () => {
  const said = [];
  view = await mount(h(Dragged, { said }));
  const sheet = document.getElementById('dragged'), grip = part('fui-sheet__grab');
  await (await drag([]))(); assert.deepEqual(said.splice(0), ['tap']);
  await (await drag([[3, 10]]))(); assert.deepEqual(said.splice(0), ['tap'], 'a shaky tap is a tap');
  const go = await drag([[200, 1000]]);
  assert.match(sheet.getAttribute('style') ?? '', /translate: 0(px)? 200px/, 'it follows the finger');
  assert.ok(sheet.classList.contains('is-dragging'));
  await go();
  assert.doesNotMatch(sheet.getAttribute('style') ?? '', /200px/);
  assert.ok(!sheet.classList.contains('is-dragging'));
  assert.deepEqual(said.splice(0), [], 'not yet half');
  await (await drag([[310, 1000]]))(); assert.deepEqual(said.splice(0), ['down'], 'past half');
  await (await drag([[10, 10], [100, 60]]))(); assert.deepEqual(said.splice(0), ['down'], 'a flick');
  await (await drag([[500, 1000]], 'pointercancel'))(); assert.deepEqual(said, [], 'nobody let go');
  await click(grip, { detail: 1 }); assert.deepEqual(said, [], 'a press is answered by its pointer');
  await click(grip, { detail: 0 }); assert.deepEqual(said, ['tap'], 'Enter and Space');
});

test('dragged up, a sheet gives a quarter; one with somewhere to go follows, and goes', async () => {
  const said = [];
  view = await mount(h(Dragged, { said }));
  const sheet = document.getElementById('dragged');
  await (async (go) => { assert.match(sheet.getAttribute('style'), /-25px/); await go(); })(await drag([[-100, 1000]]));
  assert.deepEqual(said, []);
  await view.render(h(Dragged, { said, up: true }));
  await (async (go) => { assert.match(sheet.getAttribute('style'), /-100px/); await go(); })(await drag([[-100, 1000]]));
  assert.deepEqual(said, ['up']);
});

// ---- opening and closing

test('a sheet opens on the page as a dialog, with the focus on it and nothing scrolled, and gives both back', async () => {
  const row = { current: null };
  let closed = 0, focused = null;
  const focus = window.HTMLElement.prototype.focus;
  window.HTMLElement.prototype.focus = function (how) { focused = [this, how]; return focus.call(this, how); };
  try {
    const opener = await opened({ start: row, onClose: () => { closed += 1; }, children: h('button', { ref: (el) => { row.current = el; if (el) { at(el, { top: 1100, height: 40 }); at(el.parentElement, { height: 400 }); } } }, 'v2') });
    const sheet = part('fui-sheet');
    assert.deepEqual([sheet.getAttribute('role'), sheet.getAttribute('aria-modal'), sheet.getAttribute('aria-label')], ['dialog', 'true', 'Versions']);
    assert.ok(part('fui-sheet__scrim'));
    assert.ok(part('fui-sheet__body').contains(row.current));
    assert.equal(part('fui-sheet__body').scrollTop, 920, 'the row in the middle');
    assert.ok(layer().classList.contains('is-open'));
    assert.deepEqual(focused, [sheet, { preventScroll: true }]);
    assert.ok(document.documentElement.classList.contains('fui-sheet--locked'), 'the page behind does not scroll');

    await press('Escape');
    assert.deepEqual(focused, [opener, { preventScroll: true }]);
    assert.ok(layer() && !layer().classList.contains('is-open'), 'still there while it slides away');
    assert.equal(closed, 1, 'told once');
    await sleep(GONE);
    assert.equal(layer(), null);
    assert.equal(closed, 1);
    assert.ok(!document.documentElement.classList.length, 'the page scrolls again');
  } finally { window.HTMLElement.prototype.focus = focus; }
});

test('Esc, the scrim, the handle and the × close it, and Esc goes no further', async () => {
  const ways = {
    esc: async () => { const e = await press('Escape'); assert.ok(e.defaultPrevented); },
    scrim: () => click(part('fui-sheet__scrim')),
    handle: () => click(part('fui-sheet__grab'), { detail: 0 }),
    x: () => click(layer().querySelector('.fui-button--icon')),
  };
  let heard = 0;
  const page = () => { heard += 1; };
  document.addEventListener('keydown', page);
  for (const [name, way] of Object.entries(ways)) {
    let closed = 0;
    await opened({ onClose: () => { closed += 1; } });
    await way();
    await sleep(GONE);
    assert.equal(closed, 1, name);
    assert.equal(layer(), null, name);
    view.unmount();
  }
  assert.equal(heard, 0, 'the page behind never heard the key');
  await press('Escape');
  assert.equal(heard, 1, 'closed, it answers no key');
  document.removeEventListener('keydown', page);
});

test('closed before its first frame, it never slides in', async () => {
  view = await mount(h(Page, {}));
  document.getElementById('opener').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await null;   // drawn, and no frame gone by
  assert.ok(layer(), 'it is there');
  document.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const seen = [];
  for (let i = 0; i < 6; i++) { await sleep(10); if (layer()?.classList.contains('is-open')) seen.push(i); }
  assert.deepEqual(seen, []);
  await sleep(GONE);
  assert.equal(layer(), null);
});

test('without motion it is gone without waiting for a slide', async () => {
  stillness(true);
  await opened();
  await press('Escape');
  assert.equal(layer(), null);
});

test('Tab stays inside; of two sheets the top one answers; a dialog above it that is not FinUI’s has the keys', async () => {
  const closed = [];
  function Two() {
    const [under, setUnder] = useState(true), [over, setOver] = useState(false);
    return h('div', {},
      h(ui.Sheet, { title: 'A', open: under, onClose: () => { closed.push('A'); setUnder(false); } }, h('button', { id: 'one', onClick: () => setOver(true) }, 'one'), h('button', { id: 'two' }, 'two')),
      h(ui.Sheet, { title: 'B', open: over, onClose: () => { closed.push('B'); setOver(false); } }, 'x'));
  }
  view = await mount(h(Two));
  const first = part('fui-sheet__grab'), last = document.getElementById('two');
  await press('Tab'); assert.equal(document.activeElement, first, 'from the panel to the first');
  await press('Tab', { shiftKey: true }); assert.equal(document.activeElement, last, 'back from the first to the last');
  await press('Tab'); assert.equal(document.activeElement, first, 'and round');
  const one = document.getElementById('one');
  one.focus(); await click(one);
  await press('Escape');
  assert.deepEqual(closed, ['B']);
  assert.equal(document.activeElement, one, 'the focus is back in the one under it');
  const modal = document.createElement('div');
  modal.setAttribute('aria-modal', 'true');
  modal.innerHTML = '<button>yes</button>';
  document.body.append(modal);
  modal.firstChild.focus();
  const e = await press('Escape');
  assert.ok(!e.defaultPrevented);
  assert.deepEqual(closed, ['B']);
  modal.remove();
});

test('held in a frame: it lives there, answers only its keys, and leaves the page alone', async () => {
  const phone = document.createElement('div');
  document.body.append(phone);
  let closed = 0;
  await opened({ into: phone, onClose: () => { closed += 1; } });
  const held = phone.querySelector('.fui-sheet__layer');
  assert.ok(held.classList.contains('fui-sheet__layer--contained'));
  assert.ok(held.classList.contains('is-open'));
  assert.ok(!document.documentElement.classList.length, 'the page still scrolls');
  assert.ok(!(await press('Escape', { on: document.body })).defaultPrevented, 'a key outside it is not its own');
  assert.equal(closed, 0);
  assert.ok((await press('Escape', { on: part('fui-sheet') })).defaultPrevented);
  await sleep(GONE);
  assert.equal(closed, 1);
  assert.equal(phone.querySelector('.fui-sheet__layer'), null);
  phone.remove();
});

test('drawn open in a frame, it stands there at once and takes no focus', async () => {
  const phone = document.createElement('div'), here = document.createElement('button');
  document.body.append(phone, here);
  here.focus();
  view = await mount(h(ui.Sheet, { title: 'A', open: true, into: phone, onClose() {} }, 'x'));
  assert.ok(phone.querySelector('.fui-sheet__layer').classList.contains('is-open'));
  assert.equal(document.activeElement, here);
  phone.remove(); here.remove();
  await settle();
});

test('its look: nothing scrolls the layer, and a pill or a head by the width of the window', () => {
  const look = css('components/ui/sheet.css');
  assert.match(look, /\.fui-sheet__layer \{[^}]*z-index: 60;[^}]*overflow: hidden; overflow: clip;/);
  assert.match(look, /translate: 0 104%/);
  assert.match(look, /@media \(min-width: 821px\)/);
  assert.match(look, /prefers-reduced-motion: reduce/);
});
