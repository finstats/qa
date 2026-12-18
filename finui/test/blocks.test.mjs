// The blocks, as the site shows them to copy: a file each, which is the file that draws it, complete beside FinUI, with a
// switch for each of its props and the CSS of the classes it draws.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, read } from './files.mjs';
import { runtime } from './render.mjs';

const { rulesFor, classesIn } = await load('blocks/css.ts');
const { BLOCKS, mount, h } = await runtime();
const KEYS = ['calendar', 'chart', 'form', 'list', 'state', 'look', 'page', 'watching', 'dashboard', 'account', 'library', 'phone'];
const sheet = read('blocks/blocks.css');
const nameOf = (key) => `${key[0].toUpperCase()}${key.slice(1)}Block`;

test('one block of each kind, and the code shown is the file that draws it', () => {
  assert.deepEqual(BLOCKS.map((b) => b.key), KEYS);
  for (const { key, source, Block } of BLOCKS) {
    assert.equal(source, read(`blocks/${key}.tsx`), key);
    assert.match(source, new RegExp(`^export function ${nameOf(key)}\\(`, 'm'), key);
    assert.equal(typeof Block, 'function');
  }
});

test('a block needs React and FinUI’s components, and nothing else: it works where it is pasted', () => {
  for (const { key, source } of BLOCKS) {
    for (const [, from] of source.matchAll(/^import [^;]*? from '([^']+)';$/gm)) assert.match(from, /^(react|@\/components\/ui\/[a-z.-]+)$/, `${key}: ${from}`);
  }
});

test('its switches are its props, each with what it is, and the ways FinUI create shows it use no other', () => {
  for (const { key, source, controls, preview } of BLOCKS) {
    const props = new RegExp(`export interface ${nameOf(key)}Props \\{([\\s\\S]*?)\\n\\}`).exec(source)[1];
    const named = [...props.matchAll(/^ {2}(\w+)\?:/gm)].map((m) => m[1]);
    assert.deepEqual(controls.map((c) => c.key), named, key);
    for (const options of preview) for (const name in options) assert.ok(named.includes(name), `${key}: ${name}`);
  }
});

test('a switch changes the block, and no two ways of it look the same', async () => {
  const drawn = async (Block, options) => {
    const view = await mount(h(Block, options));
    const html = view.root.innerHTML.replace(/P\d+-\d+/g, 'id');
    view.unmount();
    return html;
  };
  for (const { key, Block, controls, preview } of BLOCKS) {
    const ways = await Promise.all(preview.map((options) => drawn(Block, options)));
    assert.equal(new Set(ways).size, ways.length, key);
    // As it opens it is what its switches say, so the gallery's first picture and <Block /> in an app are one.
    const opens = Object.fromEntries(controls.map((c) => [c.key, c.choices ? c.choices[0][0] : !!c.on]));
    assert.equal(await drawn(Block, opens), await drawn(Block, {}), `${key}: a switch opens another way than the prop's default`);
  }
});

test('a block’s CSS is the rules of the classes it draws, and every one of them', () => {
  const rules = rulesFor(sheet, ['blk-agenda', 'blk-agenda__day', 'blk-list']);
  assert.match(rules, /\.blk-agenda__day \{/);
  assert.match(rules, /\.blk-agenda__day \+ \.blk-agenda__day/, 'a rule naming two of its classes');
  assert.doesNotMatch(rules, /\.blk-radar|\.blk-side/, 'rules of other blocks');
  assert.equal(rulesFor(sheet, []), '', 'no classes, no rules');
  for (const rule of rules.split('}').filter((r) => r.trim())) assert.match(rule, /\.blk-/, `a rule of no block: ${rule}`);
  assert.deepEqual(classesIn('<p class="muted blk-a"><b class="blk-a blk-b--c">'), ['blk-a', 'blk-b--c']);
});

test('every rule of blocks.css is of a class some block draws', () => {
  const code = KEYS.map((key) => read(`blocks/${key}.tsx`)).join('\n');
  const styled = new Set([...sheet.matchAll(/\.(blk-[\w-]+)/g)].map((m) => m[1]));
  for (const name of styled) assert.ok(code.includes(name) || code.includes(`${name.split('--')[0]}--\${`), `.${name} is nobody's`);
});
