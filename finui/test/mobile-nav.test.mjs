// The mobile menu's rules: which styles there are, which pages sit in a bar and which wait behind More, and where the
// thumb arc puts every page. Pure, so held here; the QA stage opens each style in a phone-sized page.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './files.mjs';
import { runtime } from './render.mjs';
const { STYLES, styleOf, split, arc } = await load('components/ui/mobile-nav.plan.ts');
const { mount, ui, h } = await runtime();

const PAGES = ['Dashboard', 'Recap', 'My profile', 'Activity', 'Together', 'Users', 'Libraries', 'Playback', 'Pipeline', 'Server', 'Security', 'Settings', 'Patch notes']
  .map((label) => ({ key: label.toLowerCase().replace(' ', '-'), label }));
const keys = (ps) => ps.map((p) => p.key);

test('five styles, the tab bar first, each with a name and a line saying what it is', () => {
  assert.deepEqual(STYLES.map((s) => s.key), ['tabs', 'peek', 'full', 'arc', 'address']);
  for (const s of STYLES) {
    assert.ok(s.label && s.line, `${s.key}: a label and a line`);
    assert.ok(Number.isFinite(s.space) && s.space >= 0, `${s.key}: how much of the bottom of the screen it keeps`);
  }
});

test('a style nobody knows is the tab bar: a choice from an older or newer version still gives a menu', () => {
  for (const s of STYLES) assert.equal(styleOf(s.key), s.key);
  for (const v of [undefined, null, '', 'drawer', 'TABS', 42]) assert.equal(styleOf(v), 'tabs', String(v));
});

test('the bar holds the pages marked primary, in their order, and More holds every other page in its order', () => {
  const pages = PAGES.map((p) => ({ ...p, primary: ['dashboard', 'activity', 'libraries', 'my-profile'].includes(p.key) }));
  const { bar, rest } = split(pages);
  assert.deepEqual(keys(bar), ['dashboard', 'my-profile', 'activity', 'libraries']);
  assert.deepEqual(keys(rest), keys(pages).filter((k) => !keys(bar).includes(k)));
});

test('fewer pages marked than the bar has room for: the first of the others fill it, and none is lost or shown twice', () => {
  const pages = PAGES.map((p) => ({ ...p, primary: p.key === 'libraries' }));
  const { bar, rest } = split(pages, 4);
  assert.deepEqual(keys(bar), ['dashboard', 'recap', 'my-profile', 'libraries'], 'page order, the marked one kept');
  assert.equal(bar.length + rest.length, pages.length);
  assert.deepEqual([...keys(bar), ...keys(rest)].sort(), keys(pages).sort());
  assert.deepEqual(keys(split(pages.slice(0, 3), 4).bar), ['dashboard', 'recap', 'my-profile'], 'a short list fits whole');
  assert.equal(split(pages.slice(0, 3), 4).rest.length, 0);
});

test('more pages marked than there is room for: the first ones get the bar', () => {
  const { bar, rest } = split(PAGES.map((p) => ({ ...p, primary: true })), 4);
  assert.deepEqual(keys(bar), ['dashboard', 'recap', 'my-profile', 'activity']);
  assert.equal(rest.length, PAGES.length - 4);
});

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
test('the thumb arc: rings round the corner, the nearest filled first, every page within one sweep and none crowding the next', () => {
  const at = arc(13);
  assert.equal(at.length, 13);
  assert.deepEqual([0, 1, 2].map((r) => at.filter((p) => p.ring === r).length), [3, 4, 6], 'three, then four, then six');
  for (let i = 1; i < at.length; i++) assert.ok(at[i].ring >= at[i - 1].ring, 'the first pages are nearest the thumb');
  for (const p of at) {
    assert.ok(p.x >= 0 && p.y >= 0, 'up and to the left of the corner');
    assert.ok(Math.hypot(p.x, p.y) <= 250, `within reach: ${Math.hypot(p.x, p.y).toFixed(0)} px`);
  }
  for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) assert.ok(dist(at[i], at[j]) >= 56, `pages ${i} and ${j} are ${dist(at[i], at[j]).toFixed(0)} px apart`);
});

test('a short menu takes the rings it needs, and nothing gives no arc at all', () => {
  assert.deepEqual(arc(5).map((p) => p.ring), [0, 0, 0, 1, 1]);
  assert.deepEqual(arc(1).map((p) => p.ring), [0]);
  assert.deepEqual(arc(0), []);
  const one = arc(1)[0];
  assert.ok(one.x > 0 && one.y > 0, 'a lone page sits on the diagonal, not on an edge');
});

test('a menu shows nothing of what an app does not have: no search, no footer, and never the word for nothing', async () => {
  // A missing search once reached the More sheet as the text "null", above its pages.
  const pages = PAGES.map((p) => ({ ...p, href: `#/${p.key}`, icon: 'home' }));
  for (const { key } of STYLES) {
    const view = await mount(h('div', {}, h(ui.MobileNav, { style: key, pages, contained: true, defaultOpen: true })));
    assert.ok(view.root.querySelectorAll('a').length >= PAGES.length, `${key}: every page`);
    assert.doesNotMatch(view.root.textContent, /null|undefined|false/, key);
    assert.equal(view.root.querySelector('.fui-mobile-nav__search, .fui-mobile-nav__foot'), null, key);
    view.unmount();
  }
});
