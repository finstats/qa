// What FinMotion's parts do to FinUI's components: the plans behind each movement, pure, so they can be held here.
// node --test qa/test/   (FinMotion is the folder above qa/, or FINMOTION_DIR)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import './lab/ts.mjs';
import { ROOT } from '../finmotion.mjs';

const DIR = ROOT;
const plan = (part) => import(path.join(DIR, 'parts', `${part}.plan.ts`));
const { stretch } = await plan('toggle');
const { inchworm, under } = await plan('tabs');
const { shake } = await plan('field');

const num = (s, re) => Number((s.match(re) || [])[1]);

test('a switch with weight: the knob stretches as it travels and lands at rest, either way', () => {
  for (const on of [true, false]) {
    const f = stretch(on, 16);
    const x = (k) => num(k.transform, /translateX\((-?[\d.]+)px\)/), sx = (k) => num(k.transform, /scaleX\(([\d.]+)\)/);
    assert.equal(x(f[0]), on ? 0 : 16, 'starts where it was');
    assert.equal(x(f.at(-1)), on ? 16 : 0, 'ends where it goes');
    assert.equal(sx(f[0]), 1); assert.equal(sx(f.at(-1)), 1, 'at rest at both ends');
    const mid = f.find((k) => k.offset != null);
    assert.ok(sx(mid) > 1.2, `stretched on the way: ${mid.transform}`);
    assert.ok(x(mid) > 0 && x(mid) < 16, 'and somewhere between');
  }
});

test('an inchworm underline: the edge on the side it goes leads, on snap; the other follows, on settle', () => {
  assert.deepEqual(inchworm(0, 2), { left: { spring: 'settle', lag: true }, right: { spring: 'snap', lag: false } });
  assert.deepEqual(inchworm(3, 1), { left: { spring: 'snap', lag: false }, right: { spring: 'settle', lag: true } });
  assert.equal(inchworm(1, 1), null, 'a tab chosen again does not move');
});

test('the underline’s edges are measured from the row as it is seen, so in a row that scrolls it is still as wide as its tab', () => {
  assert.deepEqual(under({ left: 20, width: 80 }, 300), { left: 20, right: 200 });
  assert.deepEqual(under({ left: 280, width: 180 }, 300), { left: 280, right: -160 }, 'a tab past the row’s end');
});

test('a gentle no: a head shaken the way a person does: away and back, each swing smaller, at rest at the end', () => {
  const f = shake(10);
  const xs = f.map((k) => num(k.transform, /translateX\((-?[\d.]+)px\)/));
  assert.equal(xs[0], 0); assert.equal(xs.at(-1), 0);
  const swings = xs.slice(1, -1);
  assert.ok(swings.length >= 4, 'more than a twitch');
  for (let i = 1; i < swings.length; i++) {
    assert.ok(Math.sign(swings[i]) !== Math.sign(swings[i - 1]), 'each swing the other way');
    assert.ok(Math.abs(swings[i]) < Math.abs(swings[i - 1]), 'each smaller than the one before');
  }
  assert.equal(Math.abs(swings[0]), 10, 'the first as wide as asked');
});

const { reels } = await import(path.join(DIR, 'components/motion/odometer.plan.ts'));
const { pour } = await plan('donut-chart');
const { ripple } = await plan('heatmap');

test('an odometer: each digit rolls forward to its next value, round past 9 when it must; what is not a digit just stands', () => {
  const r = reels('1,284', '1,291');
  assert.deepEqual(r.map((x) => x.kind), ['digit', 'char', 'digit', 'digit', 'digit']);
  assert.deepEqual(r.filter((x) => x.kind === 'digit').map(({ from, to }) => [from, to]), [[1, 1], [2, 2], [8, 9], [4, 11]], 'the 4 rolls on past 9 to 1');
  assert.equal(r[1].char, ',');
});

test('an odometer counting down rolls back, and a number that grows gains its new digits on the left, from 0', () => {
  const down = reels('20', '18').map(({ from, to }) => [from, to]);
  assert.deepEqual(down, [[2, 1], [0, -2]], 'the 0 rolls back past 0 to 8');
  const grew = reels('99', '101');
  assert.equal(grew.length, 3);
  assert.deepEqual([grew[0].from, grew[0].to], [0, 1], 'a new digit rolls up from 0');
});

test('a donut is poured: one share after another, the next before the last has quite settled, the larger the longer', () => {
  const p = pour([46, 38, 11, 5]);
  assert.equal(p[0].start, 0);
  for (let i = 1; i < p.length; i++) {
    assert.ok(p[i].start > p[i - 1].start, 'one after another');
    assert.ok(p[i].start < p[i - 1].start + p[i - 1].length, 'overlapping, as a pour does');
  }
  assert.ok(p[0].length > p[3].length, 'the largest share takes longest');
  const end = Math.max(...p.map((x) => x.start + x.length));
  assert.ok(Math.abs(end - 1) < 1e-9, `the whole pour is one unit long, for a spring to stretch (${end})`);
});

test('a heatmap ripple: the day pressed first, then rings around it by distance, the same on every side', () => {
  const d = ripple(7 * 3 + 2, 7, 35);   // seven to a row: the third cell of the fourth row
  assert.equal(d[7 * 3 + 2], 0);
  assert.equal(d[7 * 3 + 1], 1); assert.equal(d[7 * 3 + 3], 1); assert.equal(d[7 * 2 + 2], 1); assert.equal(d[7 * 4 + 2], 1);
  assert.ok(Math.abs(d[7 * 2 + 1] - Math.SQRT2) < 1e-9, 'a diagonal is a diagonal');
  assert.equal(d.length, 35);
});

const { shares } = await plan('donut-chart');

test('a donut’s shares are read from how FinUI drew it: each slice’s outer arc, start to end, as a part of the ring', () => {
  // As FinUI's slice() writes a path: M (outer start) A … (outer end) L … A … Z, angles clockwise from the top.
  const c = 84, outer = 82, inner = 57;
  const at = (r, a) => [+(c + r * Math.sin(a)).toFixed(2), +(c - r * Math.cos(a)).toFixed(2)];
  const slice = (a0, a1) => { const [x0, y0] = at(outer, a0), [x1, y1] = at(outer, a1), [x2, y2] = at(inner, a1), [x3, y3] = at(inner, a0); const l = a1 - a0 > Math.PI ? 1 : 0; return `M${x0} ${y0}A${outer} ${outer} 0 ${l} 1 ${x1} ${y1}L${x2} ${y2}A${inner} ${inner} 0 ${l} 0 ${x3} ${y3}Z`; };
  const T = Math.PI * 2;
  const got = shares([slice(0, T * 0.46), slice(T * 0.46, T * 0.84), slice(T * 0.84, T)], c);
  assert.deepEqual(got.map((x) => +x.toFixed(2)), [0.46, 0.38, 0.16]);
  assert.deepEqual(shares([slice(0, T * 0.9995)], c).map((x) => +x.toFixed(2)), [1], 'one slice is the whole ring');
});

const { pose } = await plan('toast');
const { band, unband, letGo } = await plan('drawer');

test('notices held like a hand of cards: piled, the newest on top and the older ones behind it, smaller and fainter', () => {
  const p = pose([40, 40, 56], false);
  assert.equal(p[0].y, 0); assert.equal(p[0].scale, 1); assert.equal(p[0].opacity, 1); assert.equal(p[0].angle, 0);
  for (let i = 1; i < p.length; i++) {
    assert.ok(p[i].y < p[i - 1].y, 'peeking out above the one in front');
    assert.ok(p[i].scale < p[i - 1].scale && p[i].opacity < p[i - 1].opacity, 'smaller and fainter');
    assert.ok(p[i].z < p[i - 1].z, 'behind');
  }
});

test('pointed at, the hand fans open: every card readable, none over another, turned a little like cards held', () => {
  const heights = [40, 64, 40], gap = 8, p = pose(heights, true, gap);
  for (let i = 0; i < p.length; i++) assert.equal(p[i].opacity, 1);
  // Every card stands on its foot (y, upwards negative): its foot is at least a gap above the head of the one in front.
  for (let i = 1; i < p.length; i++) assert.ok(p[i].y <= p[i - 1].y - heights[i - 1] - gap + 1e-9, `card ${i} clears card ${i - 1}`);
  assert.ok(p.some((x) => x.angle !== 0), 'turned a little');
  assert.ok(p.every((x) => Math.abs(x.angle) <= 4), 'never so far it is hard to read');
  assert.deepEqual(pose([40], true).map((x) => x.angle), [0], 'one card is held straight');
});

test('a sheet pulled past where it can go gives, harder and harder, like a band, and the pull is found again from the give', () => {
  assert.equal(band(0, 120), 0);
  let last = 0;
  for (const d of [20, 60, 200, 800, 5000]) { const b = band(d, 120); assert.ok(b > last && b < 120, `${d} → ${b}`); last = b; }
  assert.ok(band(200, 120) - band(100, 120) < band(100, 120) - band(0, 120), 'each pixel gives less than the one before');
  assert.equal(band(-60, 120), -band(60, 120), 'the same either way');
  for (const d of [-300, -10, 15, 90, 400]) assert.ok(Math.abs(unband(band(d, 120), 120) - d) < 1e-6, `unband undoes band at ${d}`);
});

test('a sheet let go closes when pulled down past half its height or flicked down, and otherwise goes home', () => {
  assert.equal(letGo(10, 300, 0), 'stay');
  assert.equal(letGo(110, 300, 0), 'stay', 'a third is not enough');
  assert.equal(letGo(160, 300, 0), 'close');
  assert.equal(letGo(10, 300, 1.2), 'stay', 'a twitch is no flick');
  assert.equal(letGo(30, 300, 1.2), 'close', 'a flick is enough');
  assert.equal(letGo(-40, 300, -2), 'stay', 'up is never away');
  assert.equal(letGo(200, 300, -1), 'stay', 'thrown back up, it stays');
});

const { lean } = await plan('poster');
const { gathered } = await plan('page-header');

test('a poster catches the light: it tips towards the pointer, never past its limit, and the sheen sits where the light falls', () => {
  assert.deepEqual(lean(0, 0), { ry: 0, rx: 0, x: 50, y: 50 }, 'pointed at the middle, it faces you');
  const right = lean(0.5, 0), top = lean(0, -0.5);
  assert.ok(right.ry > 0 && right.rx === 0, 'pointed at the right edge, it turns that way');
  assert.ok(top.rx > 0 && top.ry === 0, 'pointed at the top, it tips back');
  assert.equal(right.x, 100); assert.equal(top.y, 0);
  const far = lean(3, -3);
  assert.ok(Math.abs(far.ry) <= 9 && Math.abs(far.rx) <= 9, 'never past 9°');
});

test('a header that gathers: tied to the scroll, from nothing to whole over its stretch, never past either end', () => {
  assert.equal(gathered(0, 90), 0);
  assert.equal(gathered(45, 90), 0.5);
  assert.equal(gathered(500, 90), 1);
  assert.equal(gathered(-20, 90), 0, 'an overscroll above the top is still the top');
});
