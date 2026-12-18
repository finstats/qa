// A placeholder is the shape of what comes: a tile waits as the tile it becomes, part for part, so the row it stands in
// has the same height whatever the font or the density. Drawn as three loose bars it was 1.6 px short of every real one,
// and the page under it moved when the numbers came.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import './stand-in.mjs';
import { inFinUI, from } from '../finui.mjs';

const { sk } = await from('components/skeleton/skeleton.js');
const { statTile } = await from('components/stat-tile/stat-tile.js');
const classes = (el) => el.names.filter((c) => !c.startsWith('fui-skeleton'));
const shape = (el) => [classes(el).join('.'), el.kids.filter((k) => k.names && classes(k).length).map(shape)];

test('a placeholder tile has every part a tile has, in the same order', () => {
  const [tile] = sk.tiles(1).kids;
  assert.deepEqual(shape(tile), shape(statTile({ label: 'Plays', value: '128', hint: 'This week' })));
});

test('its grid takes the class the real one has, so both break into rows at the same width', () => {
  assert.deepEqual(classes(sk.tiles(3, { cls: 'fui-stat-tile__grid--three' })), ['fui-stat-tile__grid', 'fui-stat-tile__grid--three']);
  assert.equal(sk.tiles(3).kids.length, 3);
});

test('tiles without a line under the number wait without one', () => {
  const [tile] = sk.tiles(1, { hint: false }).kids;
  assert.ok(!JSON.stringify(shape(tile)).includes('fui-stat-tile__foot'));
});

test('a bar standing in for a text sits in that text’s line and adds nothing to its height', () => {
  const css = fs.readFileSync(inFinUI('components/skeleton/skeleton.css'), 'utf8');
  const rule = css.match(/(?:^|\n)\.fui-skeleton \{([^}]*)\}/)[1];
  assert.match(rule, /vertical-align: middle/); assert.doesNotMatch(rule, /margin/);
  assert.doesNotMatch(fs.readFileSync(inFinUI('components/stat-tile/stat-tile.css'), 'utf8'), /fui-skeleton/);
});
