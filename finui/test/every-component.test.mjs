// Every component as it is shown: its gallery page in each of its ways and its example, drawn on Preact (the site, FinStats)
// and on React itself (whoever installs FinUI). Both must draw the same, and React, which says when it is given an
// attribute or a tree it cannot use, must have nothing to say.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { complaints, document, runtime } from './render.mjs';

/** The options a playground opens with, and each of its controls changed on its own. */
function ways(controls) {
  const opens = Object.fromEntries(controls.map((c) => [c.key, c.choices ? c.choices[0][0] : !!c.on]));
  return [opens, ...controls.flatMap((c) => (c.choices ? c.choices.slice(1, 12).map(([value]) => value) : [!c.on]).map((value) => ({ ...opens, ...Object.fromEntries((c.excludes ?? []).map((k) => [k, false])), [c.key]: value })))];
}
/** What is drawn, without what the two write differently and mean the same by: the order of attributes, made-up ids, an
 *  empty class, what is chosen as an attribute (it is read from the field itself), and a moment later than the other. */
function plain(root) {
  for (const el of root.querySelectorAll('*')) {
    const is = Object.fromEntries([...el.attributes].map(({ name, value }) => [name, value]));
    if ('value' in is || el.matches('input, textarea, select, option')) is.value = el.value;
    if (el.matches('input')) is.checked = String(el.checked);
    for (const name in is) el.removeAttribute(name);
    if (!is.class) delete is.class;
    delete is.defaultvalue;
    delete is.selected;
    for (const name of Object.keys(is).sort()) el.setAttribute(name, is[name].replace(/P\d+-\d+|_r_\w+_/g, 'made-up').replace(/(T\d\d:\d\d):[\d.]+Z/, '$1Z'));
  }
  return root.innerHTML;
}

/** Where two pieces of markup first differ, a tag of each, or null. */
function firstDifference(a, b) {
  const [left, right] = [a, b].map((html) => html.split(/(?=<)/));
  const i = left.findIndex((tag, k) => tag !== right[k]);
  return a === b ? null : { preact: left[i], react: right[i] };
}

const preact = await runtime('preact'), react = await runtime('react');

/** Draws every way side by side on one of the two, as a page of examples is, and answers each one's markup. */
async function draw(on, elements) {
  const drawn = [];
  const said = await complaints(async () => {
    const views = await Promise.all(elements.map((element) => on.mount(element)));
    for (const { root } of views) drawn.push(plain(root));
    for (const { unmount } of views) await unmount();
  });
  document.body.replaceChildren();
  return { drawn, said };
}

/** `make(on)` gives the elements to draw; `names` says which is which. */
async function same(names, make) {
  const [one, other] = [await draw(preact, make(preact)), await draw(react, make(react))];
  names.forEach((name, i) => {
    assert.ok(one.drawn[i], `${name}: it draws something`);
    assert.equal(firstDifference(one.drawn[i], other.drawn[i]), null, `${name}: Preact and React differ`);
  });
  assert.deepEqual([...new Set([...one.said, ...other.said])], []);
}

for (const [i, component] of preact.COMPONENTS.entries()) {
  test(`${component.name}: the same on Preact and React in all its ways, and nothing to complain of`, async () => {
    const all = ways(component.meta.playground.controls);
    await same([...all.map((options) => JSON.stringify(options)), 'its example'], ({ COMPONENTS, h }) =>
      [...all.map((options) => COMPONENTS[i].meta.playground.render(options)), h(COMPONENTS[i].Example)]);
  });
}

for (const [i, { key, preview }] of preact.BLOCKS.entries()) {
  test(`the ${key} block: the same on both, as it opens and in every way FinUI create shows it`, async () => {
    const all = [{}, ...preview];
    await same(all.map((options) => JSON.stringify(options)), ({ BLOCKS, h }) => all.map((options) => h(BLOCKS[i].Block, options)));
  });
}
