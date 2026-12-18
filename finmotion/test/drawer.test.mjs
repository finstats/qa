// FinMotion's drawer held by its head, with a stand-in for the sheet FinUI draws: what each pointer event does to it, and
// that its colour reaches below it as far as it gives.
// node --test qa/test/   (FinMotion is the folder above qa/, or FINMOTION_DIR)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import './lab/ts.mjs';
import { ROOT } from '../finmotion.mjs';

const DIR = ROOT;
const { speed, band } = await import(path.join(DIR, 'parts/drawer.plan.ts'));
const { drawer: part } = await import(path.join(DIR, 'parts/drawer.ts'));

/** A sheet `height` px high, its translate as the page shows it, and what is played on it. */
function sheet(height = 400) {
  const heard = {}, played = [], at = { translate: 'none' };
  let closed = 0;
  globalThis.document = { documentElement: {} };
  globalThis.requestAnimationFrame = (f) => setTimeout(f);
  globalThis.getComputedStyle = () => ({ translate: el.style.translate || at.translate, getPropertyValue: (p) => (p.endsWith('-dur') ? '0.9s' : 'linear') });
  const head = { setPointerCapture() {} };
  const el = {
    style: { translate: '' }, dataset: {}, offsetHeight: height, isConnected: true, closest: () => null,
    addEventListener: (t, f) => { heard[t] = f; }, removeEventListener: (t) => { delete heard[t]; },
    getAnimations: () => [{ cancel() { at.translate = 'none'; } }],
    querySelector: (s) => (s === '.fui-modal__close' ? { click: () => { closed++; el.isConnected = false; } } : null),
    animate: (frames) => { played.push(frames.map((f) => f.translate)); return { finished: Promise.resolve(), effect: null, cancel() {} }; },
  };
  const stop = part.enhance(el);
  const on = (type, y, t) => heard[type]({ type, clientY: y, timeStamp: t, button: 0, pointerId: 1, target: { closest: (s) => (s === '.fui-modal__head' ? head : null) } });
  return { el, on, at, played, stop, closed: async () => { await new Promise((r) => setTimeout(r)); return closed; } };
}

test('a sheet let go past half its height goes, and FinUI closes it', async () => {
  const s = sheet();
  s.on('pointerdown', 0, 0); s.on('pointermove', 250, 400); s.on('pointerup', 250, 900);
  assert.deepEqual(s.played, [['0 250px', '0 100%']]);
  assert.equal(await s.closed(), 1);
});

test('a touch the browser takes is nobody letting go: the sheet goes home, however far down it was', async () => {
  const s = sheet();
  s.on('pointerdown', 0, 0); s.on('pointermove', 300, 50); s.on('pointercancel', 0, 60);
  assert.deepEqual(s.played, [['0 300px', '0 0']]);
  assert.equal(await s.closed(), 0);
  s.on('pointerup', 0, 70);
  assert.equal(s.played.length, 1, 'and the end that may follow is not a second one');
});

test('a sheet caught on its way home is held where it is, and let go unmoved goes home from there', () => {
  for (const at of [80, -30]) {
    const s = sheet();
    s.at.translate = `0px ${at}px`;
    s.on('pointerdown', 500, 0);
    assert.ok(Math.abs(parseFloat(s.el.style.translate.split(' ')[1]) - at) < 1e-6, `held at ${at}: ${s.el.style.translate}`);
    s.on('pointerup', 500, 300);
    assert.ok(Math.abs(parseFloat(s.played[0][0].split(' ')[1]) - at) < 1e-6, `home from ${at}: ${s.played[0]}`);
    assert.equal(s.played[0][1], '0 0');
  }
});

test('a sheet only pressed stays still: there is nothing to play', () => {
  const s = sheet();
  s.on('pointerdown', 500, 0); s.on('pointerup', 500, 100);
  assert.deepEqual(s.played, []);
});

test('how fast a sheet was let go is read over its last tenth of a second, as FinUI reads its own: not from its last two moves', () => {
  const steady = Array.from({ length: 11 }, (_, i) => ({ y: i * 10, t: i * 16 }));
  assert.ok(Math.abs(speed(steady, 160) - 0.625) < 1e-9);
  assert.equal(speed(steady, 400), 0, 'held still first, it has no speed');
  assert.equal(speed([], 0), 0); assert.equal(speed([{ y: 4, t: 5 }], 5), 0);
  const slow = [{ y: 0, t: 0 }, { y: 28, t: 500 }, { y: 29, t: 560 }, { y: 30, t: 561 }];
  assert.ok(speed(slow, 561) < 0.1, 'a trembling finger is no flick');
});

test('a sheet dragged slowly, its last two moves a moment apart, is not flicked away', () => {
  const s = sheet();
  s.on('pointerdown', 0, 0); s.on('pointermove', 28, 500); s.on('pointermove', 29, 560); s.on('pointermove', 30, 561); s.on('pointerup', 30, 562);
  assert.deepEqual(s.played, [['0 30px', '0 0']]);
});

test('pulled up as far as it gives, the shortest sheet has its colour below it and no gap', () => {
  const read = (f) => fs.readFileSync(path.join(DIR, 'parts', f), 'utf8');
  const give = Number(read('drawer.ts').match(/const GIVE = (\d+)/)[1]);
  assert.ok(Math.abs(band(-1e6, give)) <= give);
  const shadow = read('drawer.css').match(/fui-drawer--bottom[^{]*\{[^}]*box-shadow:([^;]+);/)[1];
  const steps = [...shadow.matchAll(/0 (\d+)px 0 var\(--bg-2\)/g)].map((m) => Number(m[1]));
  // A sheet with a title and nothing in it is 90 px high (FinUI's head and body padding), and a shadow has the sheet's own
  // round corners at its top (24 px in FinUI's roundest preset): each has to start behind what is above it.
  const SHORTEST = 90, ROUND = 24;
  let from = 0;
  for (const y of steps) { assert.ok(y - from <= SHORTEST - ROUND, `a gap between ${from} and ${y}`); from = y; }
  assert.ok(from >= give, `the colour ends ${from} px down; the sheet gives ${give}`);
});
