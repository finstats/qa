// Every icon as a file of its own: still as <Icon> draws it, and moving with its motion and only the rules that motion
// needs inside it. Pure, so held here; the files themselves are written by tools/build-icons.mjs and published by the site.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './files.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inFinUI, from } from '../finui.mjs';
const { iconNames, iconSvg } = await load('lib/icons.ts');
const { animatedSvg } = await load('components/ui/animated-icon.svg.ts');
const { plan, ACTS } = await load('components/ui/animated-icon.motions.ts');
const { buildIcons } = await from('tools/build-icons.mjs');

const css = fs.readFileSync(inFinUI('components/ui/animated-icon.css'), 'utf8');
const shapes = (svg) => svg.match(/<(?:path|circle|rect|ellipse)\b[^>]*\/>/g);
const styleOf = (svg) => svg.match(/<style>([\s\S]*)<\/style>/)[1];

test('an icon as a file is the icon as drawn, in currentColor, standing alone', () => {
  for (const name of iconNames()) {
    const svg = iconSvg(name);
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor"/, name);
    assert.ok(!/aria-hidden|class=|data-icon/.test(svg), `${name}: nothing of a page's icon about it`);
    assert.ok(shapes(svg).length > 0, name);
  }
  assert.match(iconSvg('pencil', 48), /width="48" height="48"/);
  assert.equal(iconSvg('no-such-icon'), null);
  assert.equal(animatedSvg('no-such-icon', css), null);
});

test('an animated icon file moves as animate() moves it: each shape drawn, and the ones that act doing their act', () => {
  for (const name of iconNames()) {
    const svg = animatedSvg(name, css), drawn = shapes(iconSvg(name)), moving = shapes(svg);
    assert.equal(moving.length, drawn.length, `${name}: the same shapes`);
    const parts = plan(name, drawn.length);
    moving.forEach((s, i) => {
      assert.ok(s.startsWith(drawn[i].slice(0, -2)), `${name} ${i}: the shape as drawn`);
      assert.match(s, /pathLength="1"/, `${name} ${i}: drawn in on a length of 1`);
      assert.equal(s.match(/data-act="(\w+)"/)?.[1] ?? null, parts[i].act, `${name} ${i}: its act`);
      if (parts[i].origin) assert.match(s, new RegExp(`transform-box: view-box; transform-origin: ${parts[i].origin}"`), `${name} ${i}: where it turns`);
    });
  }
});

test('an animated icon file carries the rules its acts need and no others, and is still with reduced motion', () => {
  for (const name of iconNames()) {
    const style = styleOf(animatedSvg(name, css));
    const acts = new Set(plan(name, shapes(iconSvg(name)).length).map((p) => p.act).filter(Boolean));
    assert.match(style, /@keyframes fui-animated-icon-draw \{/, `${name}: it is drawn in and out`);
    for (const act of ACTS) {
      const has = style.includes(`@keyframes fui-animated-icon-${act} {`);
      assert.equal(has, acts.has(act), `${name}: ${act}'s keyframes ${has ? 'but it does not' : 'missing'}`);
      if (acts.has(act) && act !== 'redraw') assert.ok(style.includes(`[data-act="${act}"] { --act: fui-animated-icon-${act};`), `${name}: the rule that plays ${act}`);
    }
    assert.match(style, /@media \(prefers-reduced-motion: reduce\) \{ \.fui-animated-icon > \* \{ animation: none; \} \}/, name);
    assert.ok(!/[<&]/.test(style), `${name}: its style is plain text inside the markup`);
    let depth = 0;
    for (const ch of style) { depth += ch === '{' ? 1 : ch === '}' ? -1 : 0; assert.ok(depth >= 0, `${name}: a brace closes nothing`); }
    assert.equal(depth, 0, `${name}: a brace left open`);
  }
  assert.match(animatedSvg('refresh', css, { cycle: '2s' }), /class="fui-animated-icon" style="--icon-cycle: 2s"/);
});

test('build-icons writes every icon twice, still and animated, into the folder it is given', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'finui-icons-'));
  try {
    assert.equal(buildIcons(out), iconNames().length);
    for (const name of iconNames()) {
      assert.equal(fs.readFileSync(path.join(out, `${name}.svg`), 'utf8'), iconSvg(name));
      assert.equal(fs.readFileSync(path.join(out, 'animated', `${name}.svg`), 'utf8'), animatedSvg(name, css));
    }
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});
