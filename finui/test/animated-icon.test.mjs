// Animated icons: every icon of lib/icons.ts has a motion of its own, and a motion moves only parts the icon has. Pure, so held
// here; the QA stage watches them move in a browser.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, read } from './files.mjs';
const { MOTIONS, ACTS, plan } = await load('components/ui/animated-icon.motions.ts');

// The icons as lib/icons.ts has them: a name and how many shapes it is made of (a later entry of a name is the one used).
const ICONS = Object.fromEntries([...read('lib/icons.ts').matchAll(/^ {2}(\w+): '(<[^']+)',$/gm)].map(([, name, svg]) => [name, svg.match(/<(path|circle|rect|ellipse|line|polyline)\b/g).length]));
const css = read('components/ui/animated-icon.css');
const of = (name) => plan(name, ICONS[name]);

test('every icon has a motion, and nothing else does', () => {
  assert.ok(Object.keys(ICONS).length >= 200, `${Object.keys(ICONS).length} icons read from lib/icons.ts`);
  assert.deepEqual(Object.keys(MOTIONS).sort(), Object.keys(ICONS).sort());
});

test('a motion moves parts the icon has, with an act there is CSS for, and every icon moves something', () => {
  for (const [name, count] of Object.entries(ICONS)) {
    const parts = plan(name, count);
    assert.equal(parts.length, count, `${name}: one entry per shape`);
    assert.ok(parts.some((p) => p.act), `${name}: only drawn in and out, nothing of it moves`);
    for (const p of parts.filter((x) => x.act)) assert.ok(ACTS.includes(p.act), `${name}: ${p.act} is no act`);
    for (const m of MOTIONS[name]) for (const i of m.parts || []) assert.ok(i >= 0 && i < count, `${name}: part ${i} of ${count}`);
  }
  for (const act of ACTS) {
    assert.match(css, new RegExp(`@keyframes fui-animated-icon-${act} \\{`), `${act}: its keyframes`);
    assert.match(css, new RegExp(`\\[data-act="${act}"\\]`), `${act}: a rule that plays it`);
  }
});

test('what an icon says it does: refresh spins, download drops into its tray, trash lifts its lid', () => {
  const refresh = of('refresh');
  assert.ok(refresh.every((p) => p.act === 'spin' && p.origin === '12px 12px'), 'the whole of refresh turns about its centre');
  const [shaft, head, tray] = of('download');
  for (const p of [shaft, head]) { assert.equal(p.act, 'exit'); assert.equal(p.dy, 1, 'downwards'); assert.equal(p.dx, 0); }
  assert.equal(tray.act, null, 'the tray stays where it is');
  const [lid, handle, can] = of('trash');
  assert.equal(lid.act, 'lift'); assert.equal(handle.act, 'lift'); assert.equal(can.act, null);
  assert.deepEqual(of('upload').slice(0, 2).map((p) => [p.act, p.dy]), [['exit', -1], ['exit', -1]], 'upload leaves upwards');
});

test('a slider’s knob takes the gap in its line with it: the line on each side stretches as the knob moves', () => {
  const s = of('sliders');
  // Three rows of a line, a gap, a line, and the knob in the gap: shapes 0 1 2, 3 4 5, 6 7 8.
  for (const [left, right, knob] of [[0, 1, 2], [3, 4, 5], [6, 7, 8]]) {
    assert.equal(s[knob].act, 'slide');
    assert.equal(s[left].act, 'stretch'); assert.equal(s[right].act, 'stretch');
    // The knob moves 3 units; the line before it gains them and the line after it loses them, each from its far end.
    const before = s[knob].dx < 0 ? s[left] : s[right], after = s[knob].dx < 0 ? s[right] : s[left];
    assert.ok(before.sx < 1 && after.sx > 1, `row of ${knob}: the line it moves towards gives way, the other follows`);
  }
  assert.ok(new Set(s.map((p) => p.k)).size === 1, 'every part of it moves at once');
});

test('a thing that moves whole moves as one: its parts turn, drop and swing together, never one after another', () => {
  // A refresh whose arrowheads turned a moment after their arcs came apart as it spun.
  for (const name of ['refresh', 'download', 'upload', 'trash', 'plug', 'plus', 'x', 'sun', 'recap', 'logout', 'external', 'alert', 'together'])
    for (const p of of(name).filter((x) => x.act)) assert.equal(p.k, 0, `${name}: a part that moves after the rest`);
});

test('parts that take turns say so: k counts them, so a group can be staggered', () => {
  assert.deepEqual(of('chart').map((p) => [p.act, p.k]), [['grow', 0], ['grow', 1], ['grow', 2], [null, 0]]);
  assert.throws(() => plan('no-such-icon', 1), /no motion/);
});

test('refresh’s arrows point the way it turns: its arcs are drawn clockwise, and it spins clockwise', () => {
  const refresh = /^ {2}refresh: '([^']+)',$/m.exec(read('lib/icons.ts'))[1];
  const sweeps = [...refresh.matchAll(/a[\d.]+ [\d.]+ [\d.]+ [01] ([01])/g)].map((m) => m[1]);
  assert.deepEqual(sweeps, ['1', '1'], 'both arcs clockwise (sweep 1), so their heads point clockwise');
  assert.ok(of('refresh').every((p) => p.dir === 1), 'and the spin goes clockwise');
});

test('home opens its door on its hinge, a bookmark unrolls from where it hangs, a link’s halves part and join, a flame burns from its base', () => {
  const [roof, walls, door] = of('home');
  assert.equal(door.act, 'door'); assert.equal(door.origin, '10px 21px', 'the door turns on its left edge');
  assert.ok(!walls.act, 'the walls stay where they are');
  assert.ok(of('bookmark').every((p) => p.act === 'unroll' && p.origin === '12px 3.5px'), 'the ribbon unrolls from its top edge');
  const [one, two] = of('link');
  assert.ok(one.act === 'join' && two.act === 'join', 'both halves');
  assert.ok(one.dx === -two.dx && one.dy === -two.dy && one.dx !== 0, 'they part in opposite directions');
  assert.ok(of('flame').every((p) => p.act === 'blaze' && p.origin === '12px 21px'), 'from its base');
  assert.ok(roof, 'home still has its roof');
});

// A path as absolute commands, [letter, ...numbers]: enough of SVG's grammar for the icons that are reshaped (M, C, A, Z,
// and their relative forms).
function absolute(d) {
  const out = [];
  let x = 0, y = 0;
  for (const [, letter, args] of d.matchAll(/([MCAZmcaz])([^MCAZmcaz]*)/g)) {
    const n = (args.match(/-?(\d+\.?\d*|\.\d+)/g) || []).map(Number);
    const L = letter.toUpperCase(), rel = letter !== L;
    if (L === 'Z') { out.push(['Z']); continue; }
    const size = { M: 2, C: 6, A: 7 }[L];
    for (let i = 0; i < n.length; i += size) {
      const a = n.slice(i, i + size);
      if (L === 'A') { if (rel) { a[5] += x; a[6] += y; } }
      else if (rel) for (let j = 0; j < size; j += 2) { a[j] += x; a[j + 1] += y; }
      [x, y] = a.slice(-2);
      out.push([L, ...a.map((v) => Math.round(v * 100) / 100)]);
    }
  }
  return out;
}
// The shapes a keyframes block gives a path, by the stops they hold.
const shapes = (name) => {
  const block = css.match(new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`))[1];
  return [...block.matchAll(/([\d.%, ]+)\{[^}]*\bd: path\("([^"]+)"\)/g)].map(([, stops, d]) => ({ stops: stops.trim(), path: absolute(d) }));
};

test('a flame burns: its tongue bends and licks either way while its base stays where it is, and it rests as it is drawn', () => {
  const drawn = absolute(read('lib/icons.ts').match(/^ {2}flame: '<path d="([^"]+)"/m)[1]);
  const frames = shapes('fui-animated-icon-blaze');
  assert.ok(new Set(frames.map((f) => JSON.stringify(f.path))).size >= 6, `${frames.length} shapes: a flicker, not a lick`);
  const rest = frames.find((f) => /\b6%/.test(f.stops) && /\b50%/.test(f.stops));
  assert.ok(rest, 'it rests between its act and the drawing out');
  assert.deepEqual(rest.path, drawn, 'at rest it is the icon as drawn');
  const letters = (p) => p.map((c) => c[0]).join('');
  const base = (p) => p.filter((c) => c[0] === 'A').map((c) => c.slice(-2));
  const tips = frames.map((f) => f.path[0][1]);
  for (const f of frames) {
    assert.equal(letters(f.path), letters(drawn), `${f.stops}: the same commands, or it cannot morph`);
    assert.deepEqual(base(f.path), base(drawn), `${f.stops}: the base stays`);
  }
  assert.ok(Math.min(...tips) <= 12 - 1.5 && Math.max(...tips) >= 12 + 1.5, `the tip licks both ways: ${tips}`);
});

// The shapes of an icon as lib/icons.ts has it, each as written.
const drawn = (name) => new RegExp(`^ {2}${name}: '([^']+)',$`, 'm').exec(read('lib/icons.ts'))[1].match(/<(?:path|circle|rect|ellipse)\b[^>]*\/>/g);

test('louder and quieter are the volume icon’s own speaker: only what is beside it changes, and that is what moves', () => {
  const [speaker] = drawn('volume');
  for (const name of ['volumeUp', 'volumeDown', 'volumeLow', 'volumeMute', 'volumeOff']) {
    assert.equal(drawn(name)[0], speaker, `${name}: the same speaker`);
    assert.ok(of(name).slice(1).some((p) => p.act), `${name}: what is beside the speaker moves`);
  }
  assert.equal(of('volumeUp')[1].act, 'pop', 'louder: its plus pops');
  assert.equal(of('volumeDown')[1].act, 'squeeze', 'quieter: its minus squeezes');
});

test('an icon switched off is crossed out last, and the cross is drawn again: headset off is deafened, mic off is muted', () => {
  for (const name of ['headsetOff', 'micOff', 'volumeOff', 'videoOff', 'cameraOff', 'bellOff', 'eyeOff', 'wifiOff', 'phoneOff']) {
    const parts = of(name);
    assert.equal(parts.at(-1).act, 'redraw', `${name}: its slash, the last shape, is drawn again`);
  }
  const on = drawn('headset'), off = drawn('headsetOff');
  assert.deepEqual(off.slice(0, -1), on, 'headset off is the headset, crossed out');
});

test('a pencil writes, a loader turns until its work is done, a switch is thrown its whole length', () => {
  assert.ok(of('pencil').every((p) => p.act === 'scribble'), 'the whole pencil writes');
  assert.ok(of('loader').every((p) => p.act === 'spin' && p.origin === '12px 12px'), 'it turns about its centre, so setBusy keeps it turning');
  assert.match(css, /@keyframes fui-animated-icon-flick \{[^}]*\{[^}]*\}[^}]*translateX\(calc\(var\(--dx\) \* 10px\)\)/, 'the knob runs the track, not a jiggle');
  assert.equal(of('toggleOn')[1].dx, -of('toggleOff')[1].dx, 'on and off are thrown opposite ways');
});

test('every act comes to rest as the icon is drawn: still at its start and from half the cycle on', () => {
  // A new act at rest from 50%, or turned to where its shape looks the same and turned back unseen at 100% (turn, twinkle, upend).
  for (const act of ['scribble', 'fold', 'wink', 'ring', 'flick', 'upend']) {
    const block = css.match(new RegExp(`@keyframes fui-animated-icon-${act} \\{([\\s\\S]*?)\\n\\}`))[1];
    assert.match(block, /(^|\n)\s*0%, 6%[,\s]/, `${act}: still at its start`);
    assert.match(block, /\b100% \{ transform: (translate\(0, 0\) rotate\(0deg\)|scaleY\(1\)|rotate\(0deg\)|translateX\(0\))/, `${act}: still at the end`);
  }
});
