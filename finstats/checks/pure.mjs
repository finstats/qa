// The web UI's rules that are nothing but rules: the clock of what is playing, the way a chart goes from one range to
// another, the units of a figure. In node, bundled as the app is (harness/node.mjs); no instance, no browser.
import { check, assert, eq, section, finish } from './lib.mjs';
import { run } from '../harness/node.mjs';

// The charts name their series as they are loaded, which in the app is after the catalogue: no matter here.
const warn = console.warn; console.warn = () => {};
const ui = await run(`
  export { answered, beat, shownAt } from '@/lib/play-clock';
  export { columnsWay, laidOut, placeOf } from '@/components/columns.plan';
  export { unitsOf } from '@/lib/figures';
  export { heightAt } from '@/components/charts/sparkline';
  export { reachAt } from '@/components/charts/radar';
`);
console.warn = warn;

section('The clock of what is playing');
const playing = (position_s, more = {}) => ({ key: 'k', item_id: '1:m', item_name: 'Big Buck Bunny', runtime_s: 600, position_s, ...more });
/** One stream's clock: what the server says, beats, and where it is shown to be after each. */
function stream() {
  let clocks = [];
  const at = () => ui.shownAt(clocks)[0]?.position_s;
  return {
    says: (position, more) => { clocks = ui.answered(clocks, [playing(position, more)]); return at(); },
    beats: (n = 1) => { for (let i = 0; i < n; i++) clocks = ui.beat(clocks); return at(); },
    ends: () => { clocks = ui.answered(clocks, []); return clocks; },
    get clocks() { return clocks; },
  };
}
await check('it opens where the server has it, in whole seconds, and goes on a second a beat', () => {
  const s = stream();
  eq([s.says(10.9), s.beats(), s.beats()], [10, 11, 12]);
});
await check('an answer a little behind or ahead is lag, not news: the number never goes back or jumps for it', () => {
  const s = stream(); s.says(11);
  eq([s.says(2), s.says(14), s.beats()], [11, 11, 12], 'nine behind, three ahead');
});
await check('a correction waits for the beat, so the number only ever changes in time with the others', () => {
  const s = stream(); s.says(11);
  eq([s.says(15), s.says(15), s.beats(), s.beats()], [11, 11, 15, 16], 'four ahead');
  eq([s.says(0), s.beats()], [16, 0], 'sixteen behind is a skip back');
});
await check('a pause is shown at once, and so is a scrub while paused, with no beat to wait for', () => {
  const s = stream(); s.says(10);
  eq([s.says(40, { is_paused: true }), s.beats(), s.says(90, { is_paused: true })], [40, 40, 90]);
  assert(ui.beat(s.clocks) === s.clocks, 'nothing is drawn again while everything is paused');
});
await check('it stops at the end of the title, and goes with the stream', () => {
  const s = stream(); s.says(599);
  eq(s.beats(3), 600); eq(s.ends(), []);
});
await check('how far a transcode is moves without touching the clock; another quality is shown as the server has it', () => {
  const s = stream(); s.says(100, { transcode: { progress: 0.1 } });
  eq(s.says(98, { transcode: { progress: 0.5 } }), 100); eq(ui.shownAt(s.clocks)[0].transcode.progress, 0.5);
  eq(s.says(98, { video: '720p' }), 98);
});

section('From one range to another');
const DAY = 864e5, box = { left: 40, right: 1040, top: 10, bottom: 210, width: 1050, height: 234 };
const columns = (days, top, values = [1, 2, 0]) => ({
  measure: 'h',
  ticks: [0, top].map((value) => ({ value, text: `${value}h` })),
  labels: { apart: 72, beyond: 24 },
  items: days.map((d) => ({ key: `d${d}`, at: d * DAY, label: `L${d}`, parts: values.map((value, i) => ({ key: 'abc'[i], color: String(i), value })) })),
});
const month = ui.laidOut(columns([1, 2, 3, 4], 10), box), week = ui.laidOut(columns([3, 4], 4, [1, 2, 1]), box);
await check('the columns go from exactly what is shown to exactly what is to be, those of both ranges the whole way', () => {
  const at = ui.columnsWay(month, week), start = at(0), end = at(1);
  for (const day of ['d3', 'd4']) eq([start.bars.get(day).x, end.bars.get(day).x], [month.bars.get(day).x, week.bars.get(day).x], day);
  eq([...end.bars.keys()].sort(), ['d3', 'd4']);
  eq([...at(0.5).bars.keys()].sort(), ['d1', 'd2', 'd3', 'd4']);
});
await check('days stay in the order of time while they move, and a column keeps its parts', () => {
  const half = ui.columnsWay(month, week)(0.5), x = (d) => half.bars.get(d).x;
  assert(x('d1') < x('d2') && x('d2') < x('d3') && x('d3') < x('d4'), ['d1', 'd2', 'd3', 'd4'].map(x).join(' '));
  eq(half.bars.get('d3').pieces.map((p) => p.key), ['a', 'b', 'c'], 'a part that was nothing grows in its own place');
});
await check('a line of the scale that is not in the new one leaves and is gone half way', () => {
  const at = ui.columnsWay(month, week);
  eq(at(0.2).ticks.get('10 10h').leaving, true); eq(at(0.5).ticks.has('10 10h'), false);
});
await check('a chart of another size is drawn anew, not stretched into it', () => {
  eq(ui.columnsWay(month, ui.laidOut(month.data, { ...box, right: 500 })), null);
});
await check('where a moment would stand on an axis, also past its ends', () => {
  eq(ui.placeOf([{ at: 0, x: 0 }, { at: 10, x: 100 }], 20), 200); eq(ui.placeOf([], 3), null);
});
await check('a figure is told apart by its units, so hours move into hours', () => {
  eq(ui.unitsOf('6d 14h').map((u) => [u.key, u.number, u.unit]), [['d', '6', 'd '], ['h', '14', 'h']]);
  eq(ui.unitsOf('1\u00a0204').map((u) => u.number), ['1\u00a0204'], 'a number with its thousands apart is one');
  eq(ui.unitsOf('%42')[0].key, 'before');
});
await check('a sparkline and a radar with more or fewer points than before start from the shape that stands there', () => {
  eq([ui.heightAt([[0, 0], [10, 10]], 5), ui.heightAt([[0, 3], [10, 10]], 50)], [5, 10]);
  eq(ui.reachAt([10, 20, 30], 1 / 3), 20);
});

section('The days a page is of');
/** lib/period.ts as a browser with these choices loads it, and what it has kept so far. */
async function browserWith(kept = {}) {
  const held = new Map(Object.entries(kept)), was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => held.get(k) ?? null, setItem: (k, v) => held.set(k, String(v)), removeItem: (k) => held.delete(k) } });
  console.warn = () => {};   // the names of the ranges, before a catalogue
  const it = await run(`/* ${Math.random()} */ export * from '@/lib/period'; export { dayAsWritten } from '@/lib/day-fields';`);
  console.warn = warn;
  return { ...it, held, at: (query) => it.periodOf(new URLSearchParams(query)), done: () => { if (was) Object.defineProperty(globalThis, 'localStorage', was); else delete globalThis.localStorage; } };
}
const october = { from: '2026-10-01', to: '2026-10-31' };
await check('an address says which days: from one to another, else a number of them, else what was chosen last, else 30', async () => {
  const b = await browserWith({ 'finstats.days': '90' });
  try {
    eq([b.at('from=2026-10-01&to=2026-10-31'), b.at('from=2026-10-31&to=2026-10-01'), b.at('from=2026-10-01&to=2026-10-31&days=7')], [october, october, october]);
    eq([b.at('days=7'), b.at('days=0'), b.at('')], [7, 0, 90]);
    // Half a span, a day there is not, a number of days no button has: as if it were not there.
    eq(['from=2026-10-01', 'from=2026-02-30&to=2026-03-01', 'from=1.10.2026&to=2026-10-31', 'days=12', 'days=abc', 'days='].map(b.at), [90, 90, 90, 90, 90, 90]);
    b.held.set('finstats.days', '2026-10-01..2026-10-31'); eq([b.at(''), b.at('days=7')], [october, 7], 'days of one’s own are kept too, and an address goes before them');
    for (const nonsense of ['soon', '..', '2026-10-01..', '12', '']) { b.held.set('finstats.days', nonsense); eq(b.at(''), 30, `kept: “${nonsense}”`); }
  } finally { b.done(); }
});
await check('a question and a link carry one way of saying it and never both', async () => {
  const b = await browserWith();
  try {
    eq([b.inLink(30), b.inLink(0), b.inLink(october)], ['days=30', 'days=0', 'from=2026-10-01&to=2026-10-31']);
    eq([Object.keys(b.during(30)).sort(), b.during(30).from, b.during(october).days], [['days', 'from', 'to'], undefined, undefined], 'what it is not is said, so that one takes the other’s place');
    eq([b.daysIn(october), b.daysIn({ from: '2026-10-25', to: '2026-10-25' }), b.daysIn({ from: '2026-03-28', to: '2026-03-30' }), b.daysIn(365), b.daysIn(0)], [31, 1, 3, 365, 0], 'how many days it is of, the nights the clocks change among them');
  } finally { b.done(); }
});
await check('the last four spans chosen are offered again, the newest first and each once; a named range is not one of them', async () => {
  const b = await browserWith(), day = (n) => ({ from: `2026-0${n}-01`, to: `2026-0${n}-02` });
  try {
    eq(b.recentSpans(), []);
    for (const n of [1, 2, 3, 4, 5]) b.keepPeriod(day(n));
    b.keepPeriod(7); b.keepPeriod(day(3));
    eq(b.recentSpans().map((x) => x.from.slice(5, 7)), ['03', '05', '04', '02']); eq(b.at(''), day(3), 'the last chosen is what the next page opens on');
    b.held.set('finstats.spans', 'x,2026-01-01..2026-01-02,30,2026-02-30..2026-03-01'); eq(b.recentSpans(), [day(1)], 'what is no span is passed over');
  } finally { b.done(); }
});
await check('a typed day is read as this person writes days, and by nothing else', async () => {
  const b = await browserWith();
  try {
    eq([b.dayAsWritten('03.04.2026', 'dd.mm.yyyy'), b.dayAsWritten('03/04/2026', 'mm/dd/yyyy'), b.dayAsWritten('3-4-2026', 'dd-mm-yyyy'), b.dayAsWritten('2026/4/3', 'yyyy/mm/dd')], ['2026-04-03', '2026-03-04', '2026-04-03', '2026-04-03']);
    eq([b.dayAsWritten('03.04.26', 'dd.mm.yyyy'), b.dayAsWritten('2026-04-03', 'dd.mm.yyyy'), b.dayAsWritten('3 April', 'dd.mm.yyyy'), b.dayAsWritten('03.04.2026', '')], [null, null, null, null], 'left to the field');
  } finally { b.done(); }
});

finish();
