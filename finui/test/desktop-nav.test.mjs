// The desktop menu's rules: which styles there are and what room each keeps, which may sit on the right, the groups, the
// pins, and a group's colour. Pure, so held here; the QA stage opens each style in a desktop-sized page.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './files.mjs';
const { STYLES, styleOf, sideOf, groups, pinsOf, toggled, tone, dockShown } = await load('components/ui/desktop-nav.plan.ts');

const PAGES = [['Dashboard', 'You', true], ['Recap', 'You'], ['My profile', 'You', true], ['Activity', 'Watching', true], ['Together', 'Watching'],
  ['Users', 'Library'], ['Libraries', 'Library', true], ['Settings', 'Server'], ['Patch notes', 'Server']]
  .map(([label, group, primary]) => ({ key: label.toLowerCase().replace(' ', '-'), label, group, primary: !!primary }));

test('eight styles, today’s sidebar first, each saying what it is and what room it keeps', () => {
  assert.deepEqual(STYLES.map((s) => s.key), ['sidebar', 'grouped', 'rail', 'search', 'dock', 'command', 'pinned', 'tiles']);
  for (const s of STYLES) {
    assert.ok(s.label && s.line, `${s.key}: a label and a line`);
    assert.ok(['side', 'bottom', 'top'].includes(s.edge), `${s.key}: the edge it keeps`);
    assert.ok(Number.isFinite(s.size) && s.size > 0, `${s.key}: how much of it`);
  }
  assert.equal(STYLES.find((s) => s.key === 'dock').edge, 'bottom');
  assert.equal(STYLES.find((s) => s.key === 'command').edge, 'top');
  const rail = STYLES.find((s) => s.key === 'rail');
  assert.equal(rail.label, 'Rail that opens');
  assert.equal(rail.size, 60, 'a rail keeps no more than its icons');
  assert.ok(rail.opens >= 220, 'and opens into the whole sidebar, over the page');
  for (const s of STYLES.filter((x) => x.key !== 'rail')) assert.equal(s.opens, undefined, `${s.key}: keeps what it shows`);
});

test('a style nobody knows is today’s sidebar', () => {
  for (const s of STYLES) assert.equal(styleOf(s.key), s.key);
  for (const v of [undefined, null, '', 'tabs', 'SIDEBAR', 7]) assert.equal(styleOf(v), 'sidebar', String(v));
});

test('a sidebar may sit on the right; a dock and a command bar have no side at all', () => {
  for (const s of STYLES.filter((x) => x.edge === 'side')) {
    assert.equal(sideOf(s.key, 'right'), 'right', s.key);
    assert.equal(sideOf(s.key, 'left'), 'left', s.key);
    for (const v of [undefined, '', 'up', true]) assert.equal(sideOf(s.key, v), 'left', `${s.key}: ${v} is the left`);
  }
  for (const k of ['dock', 'command']) assert.equal(sideOf(k, 'right'), null, k);
  assert.equal(sideOf('nonsense', 'right'), 'right', 'an unknown style is the sidebar, which may move');
});

test('pages fall into their groups in the order the groups first appear, each group in page order', () => {
  assert.deepEqual(groups(PAGES).map((g) => [g.name, g.pages.map((p) => p.key)]), [
    ['You', ['dashboard', 'recap', 'my-profile']], ['Watching', ['activity', 'together']], ['Library', ['users', 'libraries']], ['Server', ['settings', 'patch-notes']]]);
  assert.deepEqual(groups([{ key: 'a' }, { key: 'b', group: 'G' }, { key: 'c' }]).map((g) => [g.name, g.pages.map((p) => p.key)]), [['', ['a', 'c']], ['G', ['b']]], 'pages without a group are one group with no name');
});

test('pins: the primary pages until somebody pins, then theirs, in the order they pinned, and only pages that exist', () => {
  assert.deepEqual(pinsOf(PAGES, null), ['dashboard', 'my-profile', 'activity', 'libraries']);
  assert.deepEqual(pinsOf(PAGES, undefined), ['dashboard', 'my-profile', 'activity', 'libraries']);
  assert.deepEqual(pinsOf(PAGES, ['settings', 'recap']), ['settings', 'recap'], 'their order, not the page order');
  assert.deepEqual(pinsOf(PAGES, []), [], 'nothing pinned stays nothing pinned');
  assert.deepEqual(pinsOf(PAGES, ['gone', 'recap', 'recap']), ['recap'], 'a page that is gone, and a pin twice');
  assert.deepEqual(pinsOf(PAGES, 'recap'), ['dashboard', 'my-profile', 'activity', 'libraries'], 'something that is no list');
});

test('a pin pressed comes off, an unpinned page goes on at the end', () => {
  assert.deepEqual(toggled(['a', 'b'], 'c'), ['a', 'b', 'c']);
  assert.deepEqual(toggled(['a', 'b', 'c'], 'b'), ['a', 'c']);
  assert.deepEqual(toggled([], 'a'), ['a']);
});

test('a group’s colour: the four chart colours in turn', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(tone), [1, 2, 3, 4, 1, 2, 2]);
});

test('the dock goes while the page is scrolled down, and comes back scrolling up, at the top, near the pointer or the focus', () => {
  const at = (o) => dockShown({ was: true, scrollY: 800, dy: 0, near: false, focused: false, ...o });
  assert.equal(at({ dy: 30 }), false, 'scrolling down tucks it away');
  assert.equal(at({ was: false, dy: -30 }), true, 'scrolling up brings it back');
  assert.equal(at({ was: false, dy: 30, near: true }), true, 'a pointer near the bottom edge brings it back, whatever the scroll does');
  assert.equal(at({ was: false, dy: 30, focused: true }), true, 'so does the keyboard: a focused dock is never hidden');
  assert.equal(at({ was: false, dy: 30, scrollY: 20 }), true, 'at the top of the page it is always there');
  assert.equal(at({ was: false, dy: 2 }), false, 'a scroll of a pixel or two changes nothing');
  assert.equal(at({ was: true, dy: -2 }), true);
});
