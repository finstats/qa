// FinMotion moves on four springs (settle, snap, drift, glide) and nothing else: each is physics compiled once to a CSS
// linear() curve and a duration, kept as tokens, paced by FinUI's own Motion choice and stilled by reduced motion.
// FinMotion's tests live here, in its QA repository (finmotion/qa, git-ignored there), never in FinMotion's: tests are
// not published. node --test qa/test/   (FinMotion is the folder above qa/, or FINMOTION_DIR)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import './lab/ts.mjs';
import { ROOT } from '../finmotion.mjs';

const DIR = ROOT;
const { SPRINGS, springOf } = await import(path.join(DIR, 'lib/springs.ts'));
const { timing, paceOf } = await import(path.join(DIR, 'lib/motion.ts'));
const css = fs.readFileSync(path.join(DIR, 'lib/springs.css'), 'utf8');
const NAMES = ['settle', 'snap', 'drift', 'glide'];
const declared = (text, name) => { const m = text.match(new RegExp(`${name}:\\s*([^;]+);`)); return m && m[1].trim(); };

test('there are four springs, each a feeling', () => {
  assert.deepEqual(Object.keys(SPRINGS), NAMES);
  for (const k of NAMES) assert.ok(SPRINGS[k].line, `${k} says what it is for`);
});

test('a spring compiles to a linear() curve from 0 to 1 and the time it takes to rest', () => {
  for (const k of NAMES) {
    const { ms, curve } = springOf(SPRINGS[k]);
    assert.ok(ms > 100 && ms < 1500, `${k}: ${ms} ms`);
    assert.match(curve, /^linear\(0, [-\d., ]+, 1\)$/, k);
  }
  const ms = Object.fromEntries(NAMES.map((k) => [k, springOf(SPRINGS[k]).ms]));
  assert.ok(ms.snap < ms.settle && ms.settle < ms.glide, JSON.stringify(ms));
  const peak = (k) => Math.max(...springOf(SPRINGS[k]).samples);
  assert.ok(peak('drift') > 1.05, `drift overshoots (${peak('drift')})`);
  assert.ok(peak('settle') < 1.01, `settle rests without a wobble you could name (${peak('settle')})`);
});

test('lib/springs.css carries every spring as springs.ts computes it, its time paced by --fm-pace', () => {
  for (const k of NAMES) {
    const { ms, curve } = springOf(SPRINGS[k]);
    assert.equal(declared(css, `--spring-${k}-dur`), `calc(${ms}ms * var(--fm-pace))`, `--spring-${k}-dur`);
    assert.equal(declared(css, `--spring-${k}-curve`), curve, `--spring-${k}-curve`);
    assert.equal(declared(css, `--spring-${k}`), `var(--spring-${k}-dur) var(--spring-${k}-curve)`, `--spring-${k}`);
  }
  assert.equal(declared(css, '--fm-pace'), '1', 'at the pace FinUI ships with until told otherwise');
});

test('reduced motion stills every spring, above anything a page or a script set', () => {
  const block = css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*:root\s*\{([^}]*)\}/);
  assert.ok(block, 'a :root rule under prefers-reduced-motion');
  assert.equal(declared(block[1], '--fm-pace'), '0 !important', 'important: motion() writes the pace on the page itself');
});

test('FinUI’s Motion choice is the pace: its --ease against the 150 ms it ships with', () => {
  assert.equal(paceOf('150ms ease'), 1);
  assert.equal(paceOf(' 80ms ease'), 80 / 150, 'Quick');
  assert.equal(paceOf('260ms ease'), 260 / 150, 'Slow');
  assert.equal(paceOf('0s'), 0, 'Off');
  assert.equal(paceOf('240ms cubic-bezier(.34, 1.56, .64, 1)'), 1.6, 'Springy');
  assert.equal(paceOf('.2s ease'), 200 / 150, 'seconds');
  assert.equal(paceOf(''), 1, 'no FinUI under it: its own pace');
});

test('a movement in script reads the same tokens, and is still when they or the device say so', () => {
  const style = (o) => ({ getPropertyValue: (n) => o[n] ?? '' });
  assert.deepEqual(timing(style({ '--spring-snap-dur': ' 240ms', '--spring-snap-curve': ' linear(0, 0.5, 1)' }), 'snap'), { duration: 240, easing: 'linear(0, 0.5, 1)' });
  assert.equal(timing(style({ '--spring-glide-dur': '0.5s', '--spring-glide-curve': 'linear(0, 1)' }), 'glide').duration, 500);
  assert.equal(timing(style({ '--spring-snap-dur': '0s', '--spring-snap-curve': 'linear(0, 1)' }), 'snap').duration, 0, 'Motion: Off');
  assert.equal(timing(style({ '--spring-snap-dur': '240ms', '--spring-snap-curve': 'linear(0, 1)' }), 'snap', { reduced: true }).duration, 0, 'reduced motion');
  assert.throws(() => timing(style({}), 'wobble'), /no spring/);
});

test('leaving is quicker than arriving and gathers speed as it goes: a third of the spring, on a curve that ends fast', () => {
  const style = { getPropertyValue: (n) => ({ '--spring-snap-dur': '433ms', '--spring-snap-curve': 'linear(0, 0.5, 1)' })[n] ?? '' };
  const t = timing(style, 'snap', { leaving: true });
  assert.equal(t.duration, Math.round(433 / 3));
  const [x1, y1] = t.easing.match(/[\d.]+/g).map(Number);
  assert.ok(y1 < x1 * 0.5, `starts slowly, ends fast: ${t.easing}`);
});

test('the times are registered as <time> and the pace as <number>, so a script reads them computed, not as calc() text', () => {
  const registered = (name) => css.match(new RegExp(`@property ${name} \\{([^}]*)\\}`));
  for (const k of NAMES) {
    const r = registered(`--spring-${k}-dur`);
    assert.ok(r, `--spring-${k}-dur is registered`);
    assert.match(r[1], /syntax: '<time>'/); assert.match(r[1], /inherits: true/);
  }
  const p = registered('--fm-pace');
  assert.ok(p, '--fm-pace is registered'); assert.match(p[1], /syntax: '<number>'/); assert.match(p[1], /initial-value: 1/);
});
