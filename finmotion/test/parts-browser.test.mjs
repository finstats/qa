// FinMotion's parts on FinUI's real components, in a real browser, with Preact and with React 19. Whoever draws the page owns
// its nodes: a part moves what is drawn, and the page may draw it again at any moment, halfway through a movement too. Each
// test makes a part move, has the page redrawn under it, and looks for what went wrong before (something thrown, a figure or
// a notice left behind or twice on screen, a movement that never came).
// node --test qa/test/
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { open, REACTS } from './lab/lab.mjs';

for (const which of Object.keys(REACTS)) {
  describe(`the parts, with ${which}`, () => {
    let s;
    before(async () => { s = await open(which); });
    after(() => s?.close());

    test('a switch is thrown across when React says it is on, stretched on the way; drawn again midway it goes on', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, film, moving, useState } = lab;
        let redraw;
        function App() {
          const [on, setOn] = useState(false);
          const [look, setLook] = useState('');
          redraw = () => setLook('wide');
          return h(Motion, null, h(ui.Toggle, { checked: on, onChange: setOn, className: look, 'aria-label': 'Public' }));
        }
        const t = mount(h(App));
        await frames(2);
        const still = moving(t.box).length;
        t.$('.fui-toggle').click();
        const widest = film(() => new DOMMatrix(getComputedStyle(t.$('.fui-toggle__knob')).transform).a, 500);
        await frames(2);
        redraw();
        await frames(1);
        const on = moving(t.$('.fui-toggle__knob')).length;
        return { still, on: on > 0, widest: Math.max(...await widest), is: t.$('.fui-toggle').className };
      });
      assert.equal(seen.still, 0, 'a switch that is drawn does not move');
      assert.ok(seen.widest > 1.2, `stretched on the way (${seen.widest})`);
      assert.ok(seen.on, 'still on its way after a redraw');
      assert.equal(seen.is, 'fui-toggle wide');
    });

    test('a switch whose page says no stays still, and one set back when saving fails travels back', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, moving, useState } = lab;
        let fail;
        function App() {
          const [saved, setSaved] = useState(false);
          fail = () => setSaved(false);
          return h(Motion, null, h(ui.Toggle, { checked: false, onChange() {}, 'aria-label': 'Refused' }), h(ui.Toggle, { checked: saved, onChange: setSaved, 'aria-label': 'Saved' }));
        }
        const t = mount(h(App));
        await frames(2);
        const [refused, saved] = t.$$('.fui-toggle');
        const thrown = (el) => moving(el).map((a) => a.effect.getKeyframes()).filter((k) => k.length === 3).map((k) => `${k[0].transform} to ${k[2].transform}`);
        refused.click(); saved.click(); await frames(2);
        const out = [thrown(refused), thrown(saved)];
        for (const a of t.box.getAnimations({ subtree: true })) a.cancel();
        fail(); await frames(2);
        out.push(thrown(saved));
        return out;
      });
      const rest = 'translateX(0px) scaleX(1)', on = 'translateX(16px) scaleX(1)';
      assert.deepEqual(seen, [[], [`${rest} to ${on}`], [`${on} to ${rest}`]]);
    });

    test('the line under the tabs follows the one chosen: pressed, added before it, counted again, and through a new className', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, wait, moving } = lab;
        const tab = (key, label, count) => ({ key, label, count, panel: label });
        const App = ({ tabs, value, fill }) => h(Motion, null, h(ui.Tabs, { label: 'Film', tabs, value, fill }));
        const t = mount(h(App, { value: 'b', tabs: [tab('a', 'Overview'), tab('b', 'Plays', 8)] }));
        const row = t.$('.fui-tabs__list'), line = () => t.$('.fm-tabs__line');
        const under = () => {
          const a = line().getBoundingClientRect(), b = t.$('[aria-selected="true"]').getBoundingClientRect();
          return Math.abs(a.left - b.left) < 1 && Math.abs(a.right - b.right) < 1;
        };
        const out = {};
        await frames(1);
        out.laid = under() && !moving(row).length;
        const tabs = [tab('a', 'Overview'), tab('b', 'Plays', 128000)];
        t.render(h(App, { value: 'b', tabs }));
        await null;
        out.widened = under() && !moving(row).length;
        t.render(h(App, { value: 'b', tabs: [tab('z', 'First'), ...tabs], fill: true }));
        await null;
        out.pushed = under() && !moving(row).length;
        t.render(h(App, { value: 'z', tabs: [tab('z', 'First'), ...tabs], fill: true }));
        await null;
        out.inches = new Set(moving(line()).map((a) => a.effect.getTiming().delay)).size === 2;
        t.render(h(App, { value: 'z', tabs: [tab('z', 'First'), tab('a', 'Overview')] }));   // its className again, midway
        out.lined = getComputedStyle(t.$('[aria-selected="true"]')).borderBottomColor;
        await wait(1500);
        out.there = under();
        out.lines = t.$$('.fm-tabs__line').length;
        return out;
      });
      assert.deepEqual(seen, { laid: true, widened: true, pushed: true, inches: true, lined: 'rgba(0, 0, 0, 0)', there: true, lines: 1 });
    });

    test('a field shakes its head at a new error, at another one in its place, and at the same one when it is sent again', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, moving } = lab;
        const App = ({ error, help }) => h(Motion, null, h('form', { onSubmit: (e) => e.preventDefault() }, h(ui.FormField, { id: 'email', label: 'E-mail', error, help }), h('button', null, 'Send')));
        const t = mount(h(App));
        const no = async () => {
          await frames(2);
          const shaking = moving(t.$('.fui-field__input')).filter((a) => a.effect.getKeyframes().some((k) => /translateX\(-8px\)/.test(k.transform)));
          for (const a of t.box.getAnimations({ subtree: true })) a.cancel();
          return shaking.length;
        };
        const out = [];
        out.push(await no());
        t.render(h(App, { error: 'Write an address.' })); out.push(await no());
        t.render(h(App, { error: 'Write an address.', help: 'Where it goes' })); out.push(await no());
        t.render(h(App, { error: 'That is not an address.' })); out.push(await no());
        t.$('form').requestSubmit(); out.push(await no());
        t.render(h(App)); out.push(await no());
        t.$('form').requestSubmit(); out.push(await no());
        return out;
      });
      assert.deepEqual(seen, [0, 1, 0, 1, 1, 0, 0]);
    });

    test('a copy is ticked in one stroke with a ring around it, and the button is React’s own again after', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, wait, moving } = lab;
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
        const App = ({ label }) => h(Motion, null, h(ui.CopyButton, { text: 'Sintel', label }));
        const t = mount(h(App, { label: 'Copy' }));
        await frames(2);
        const button = t.$('button'), out = {};
        for (const round of ['once', 'twice']) {
          button.click();
          await frames(3);
          const strokes = moving(button.querySelector('svg')).filter((a) => a.effect.getKeyframes()[0].strokeDashoffset === '1');
          t.render(h(App, { label: `Copy ${round}` }));
          out[round] = { strokes: strokes.length > 0, rings: button.querySelectorAll('.fm-copy__ring').length };
          await wait(2300);
        }
        out.after = [button.children.length, button.querySelector('svg').dataset.icon, button.title];
        return out;
      });
      assert.deepEqual(seen, { once: { strokes: true, rings: 1 }, twice: { strokes: true, rings: 1 }, after: [1, 'copy', 'Copy twice'] });
    });

    test('a tile’s figure rolls to the next one, its text true all the while, whatever is drawn under the reels', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, wait, moving } = lab;
        const App = ({ value, className }) => h(Motion, null, h(ui.StatTile, { label: 'Plays here', value, className }));
        const t = mount(h(App, { value: '1,284' }));
        const value = () => t.$('.fui-stat-tile__value');
        const now = () => ({ says: value().textContent, reels: t.$$('.fm-odometer__reels').length, rolling: moving(value()).length > 0, hidden: getComputedStyle(value()).webkitTextFillColor === 'rgba(0, 0, 0, 0)' });
        const out = {};
        await frames(2);
        out.drawn = now();
        t.render(h(App, { value: '1,421' })); await frames(3);
        out.rolls = now();
        t.render(h(App, { value: '1,421', className: 'wide' })); await frames(1);
        out.redrawn = now();
        t.render(h(App, { value: '99' })); await frames(3);
        out.again = now();
        t.render(h(App, { value: h('em', null, 'Loading') })); await frames(1);
        out.loading = now();
        t.render(h(App, { value: '7' })); await wait(2200);
        out.rests = { ...now(), html: value().innerHTML };
        t.render(h(App, { value: '8' })); await frames(2);
        t.render(h(Motion, null)); await frames(2);
        out.gone = t.box.innerHTML;
        return out;
      });
      assert.deepEqual(seen.drawn, { says: '1,284', reels: 0, rolling: false, hidden: false });
      assert.deepEqual(seen.rolls, { says: '1,421', reels: 1, rolling: true, hidden: true });
      assert.deepEqual(seen.redrawn, { says: '1,421', reels: 1, rolling: true, hidden: true }, 'a redraw leaves it rolling');
      assert.deepEqual(seen.again, { says: '99', reels: 1, rolling: true, hidden: true }, 'one set of reels, for the figure that is there');
      assert.deepEqual(seen.loading, { says: 'Loading', reels: 0, rolling: false, hidden: false }, 'nothing of the figure is left over what took its place');
      assert.deepEqual(seen.rests, { says: '7', reels: 0, rolling: false, hidden: false, html: '7' });
      assert.equal(seen.gone, '');
    });

    test('the reels end exactly where the figure stands, so nothing jumps when they are taken away', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames } = lab;
        await document.fonts.load('650 26px "Inter Variable"');
        const App = ({ value }) => h(Motion, null, h(ui.StatTile, { label: 'Hours', value }));
        const t = mount(h(App, { value: '17h 41m' }));
        await frames(2);
        t.render(h(App, { value: '21h 14m' }));
        await frames(2);
        const value = t.$('.fui-stat-tile__value'), text = value.firstChild, range = document.createRange();
        const columns = t.$$('.fm-odometer__reels > *').map((col) => col.getBoundingClientRect());
        return columns.map((col, i) => {
          range.setStart(text, i); range.setEnd(text, i + 1);
          const glyph = range.getBoundingClientRect();
          return [col.left - glyph.left, col.right - glyph.right, (col.top + col.bottom - glyph.top - glyph.bottom) / 2];
        });
      });
      assert.equal(seen.length, 7);
      for (const off of seen) assert.ok(off.every((px) => Math.abs(px) < 0.6), JSON.stringify(seen));
    });

    test('a new tile under an old label rolls from the figure the old one showed; two tiles of one label are two figures', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames } = lab;
        const tile = (key, value, className) => h(ui.StatTile, { key, label: 'People here', value, className });
        const t = mount(h(Motion, null, tile('monday', '5'), tile('twin', '9')));
        const reels = () => t.$$('.fm-odometer__reels').length;
        await frames(2);
        const out = { beside: reels() };
        t.render(h(Motion, null, tile('tuesday', '6'))); await frames(2);
        out.after = reels();
        t.render(h(Motion, null, tile('zero', '42', 'fm-roll'))); await null;
        out.fromZero = t.$$('.fm-odometer__reel').map((r) => r.getAnimations()[0].effect.getKeyframes()[0].transform).join(' ');
        return out;
      });
      assert.equal(seen.beside, 0); assert.equal(seen.after, 1);
      assert.equal(seen.fromZero, 'translateY(calc(-10 * var(--fm-odometer-line))) translateY(calc(-10 * var(--fm-odometer-line)))', 'both digits from 0, and before anything was painted');
    });

    test('charts come in once, from nothing, before they are painted whole; new numbers midway neither stop nor repeat it', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, wait, moving } = lab;
        const charts = (k) => h(Motion, null,
          h(ui.BarChart, { categories: ['Mon', 'Tue', 'Wed'], series: [{ name: 'Plays', values: [3, 5, 2 + k] }], height: 100 }),
          h(ui.LineChart, { labels: ['a', 'b', 'c'], series: [{ name: 'Plays', values: [1, 4, 2 + k] }], height: 100 }),
          h(ui.DonutChart, { parts: [{ name: 'Films', value: 46 }, { name: 'Episodes', value: 38 + k }], size: 100 }),
          h(ui.Sparkline, { values: [1, 3, 2, 5 + k], label: 'Plays' }));
        const t = mount(charts(0));
        const count = () => ['.fui-bar-chart__box', '.fui-line-chart__box', '.fui-donut-chart__svg', '.fui-sparkline'].map((c) => moving(t.$(c)).length);
        const out = {};
        await null;
        out.first = count();   // in the same task: nothing has been painted yet
        out.bar = getComputedStyle(t.$('.fui-chart__bar-group')).transform;
        t.render(charts(6));
        out.midway = count();
        await wait(2600);
        out.over = count();
        t.render(charts(1)); await wait(50);
        out.later = count();
        out.lengths = t.$$('[pathLength]').length;
        return out;
      });
      assert.deepEqual(seen.first, [3, 3, 1, 3]);
      assert.equal(seen.bar, 'matrix(1, 0, 0, 0, 0, 0)', 'the first frame has no columns yet');
      assert.deepEqual(seen.midway, seen.first);
      assert.deepEqual(seen.over, [0, 0, 0, 0]); assert.deepEqual(seen.later, [0, 0, 0, 0]);
      assert.equal(seen.lengths, 0, 'what a pen needs is off the line again');
    });

    test('a chart drawn before its numbers are there comes in when they are; one out of sight waits to be seen', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, moving } = lab;
        const App = ({ days, gap }) => h(Motion, null, h('div', { style: { height: gap } }), h(ui.BarChart, { categories: days, series: [{ name: 'Plays', values: days.map((_, i) => i + 1) }] }));
        const t = mount(h(App, { days: [], gap: 0 }));
        await frames(2);
        const out = [moving(t.box).length];
        t.render(h(App, { days: ['Mon', 'Tue'], gap: 0 })); await null;
        out.push(moving(t.box).length);
        lab.clear();
        const far = mount(h(App, { days: ['Mon', 'Tue', 'Wed'], gap: 3000 }));
        await frames(4);
        out.push(moving(far.box).length);
        far.$('.fui-bar-chart__box').scrollIntoView(); await frames(6);
        out.push(moving(far.box).length);
        window.scrollTo(0, 0);
        return out;
      });
      assert.deepEqual(seen, [0, 2, 0, 3]);
    });

    test('a heatmap ripples from the cell pressed, and what is drawn over it meanwhile changes nothing', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, moving } = lab;
        const App = ({ k }) => h(Motion, null, h(ui.Heatmap, { rows: ['Mon', 'Tue', 'Wed'], cols: ['00', '01', '02', '03'], values: [[1, 2, 3, 4], [2, 3, 4, 5], [3, 4, 5, 6 + k]] }));
        const t = mount(h(App, { k: 0 }));
        await frames(2);
        const r = t.$$('.fui-heatmap__cell')[5].getBoundingClientRect();
        t.$('.fui-heatmap__box').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 3, clientY: r.top + 3 }));
        t.render(h(App, { k: 3 }));
        const rings = moving(t.box).map((a) => a.effect.getTiming().delay);
        return { cells: rings.length, first: rings.indexOf(0), rings: new Set(rings).size > 2 };
      });
      assert.deepEqual(seen, { cells: 12, first: 5, rings: true });
    });

    test('a bar runs on film while its class says so, its strip following the share through every redraw', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, wait } = lab;
        const App = ({ value, film, tone }) => h(Motion, null, h(ui.ProgressBar, { label: 'Sintel', value, tone, className: film ? 'fm-film' : undefined }));
        const t = mount(h(App, { value: 0.2 }));
        const at = () => t.$$('.fm-progress__frames').map((f) => [f.style.getPropertyValue('--fm-progress-at'), f === f.parentNode.firstChild]);
        const out = [];
        await frames(1); out.push(at());
        t.render(h(App, { value: 0.2, film: true })); await frames(1); out.push(at());
        t.render(h(App, { value: 0.5, film: true, tone: 'good' })); await null; out.push(at());
        const place = () => getComputedStyle(t.$('.fm-progress__frames')).backgroundPosition;
        const from = place(); await wait(150); out.push(place() !== from);
        t.render(h(App, { value: null, film: true })); await null; out.push(at());
        t.render(h(App, { value: 0.5 })); await null; out.push(at(), t.$('.fui-progress__track').children.length);
        return out;
      });
      assert.deepEqual(seen, [[], [['0.2', true]], [['0.5', true]], true, [['0', true]], [], 1]);
    });

    test('notices pile, fan open under the pointer, and drop away as copies; one sent while another leaves takes its place', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, wait, moving } = lab;
        const t = mount(h(Motion, null, h(ui.Toaster)));
        await frames(2);   // the Toaster draws its region once it is in a page
        const region = document.querySelector('.fui-toast__region');
        const cards = () => [...region.querySelectorAll('.fui-toast:not(.fm-toast--leaving)')];
        const words = () => cards().map((c) => c.querySelector('.fui-toast__text').textContent).join(' ');
        const out = {};
        const first = ui.toast({ text: 'one', sticky: true });
        await frames(1);
        const second = ui.toast({ text: 'two', sticky: true }), third = ui.toast({ text: 'three', sticky: true });
        await frames(2);
        out.rising = moving(region).length;
        await wait(1200);
        const box = (c) => c.getBoundingClientRect();
        out.piled = cards().map((c) => [c.inert, Math.round(box(cards()[0]).bottom - box(c).bottom) < 40]);
        cards()[0].dispatchEvent(new PointerEvent('pointerenter'));
        await wait(1200);
        const tops = cards().map((c) => box(c).top);
        out.fanned = tops.every((top, i) => !i || box(cards()[i]).bottom <= tops[i - 1] + 6) && cards().every((c) => !c.inert);
        second(); await frames(1);
        out.leaving = [words(), region.querySelectorAll('.fm-toast--leaving').length];
        const fourth = ui.toast({ text: 'four', sticky: true }); await frames(2);
        out.came = words();
        await wait(600);
        out.after = [words(), region.children.length];
        first(); third(); fourth(); await frames(1);
        out.last = region.querySelectorAll('.fm-toast--leaving').length;
        await wait(600);
        out.empty = region.childNodes.length;
        t.render(h(Motion, null)); await frames(1);
        out.gone = document.querySelectorAll('.fui-toast__region').length;
        return out;
      });
      assert.deepEqual(seen, {
        rising: 3, piled: [[false, true], [true, true], [true, true]], fanned: true, leaving: ['three one', 1],
        came: 'four three one', after: ['four three one', 3], last: 3, empty: 0, gone: 0,
      });
    });

    test('a sheet held by its head follows the finger through redraws; let go far down, React closes it', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, wait, moving, useState, flushSync } = lab;
        let say;
        function App({ keep }) {
          const [isOpen, setOpen] = useState(true);
          const [words, setWords] = useState('2008');
          say = setWords;
          return h(Motion, null, h(ui.Drawer, { side: 'bottom', title: 'Big Buck Bunny', open: isOpen, onClose: () => { if (!keep) setOpen(false); } }, h('p', { style: { height: 200 } }, words)));
        }
        mount(h(App));
        const sheet = () => document.querySelector('.fui-drawer');
        const head = () => sheet().querySelector('.fui-modal__head');
        const press = (type, y) => head().querySelector('.fui-modal__title').dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: 40, clientY: y }));
        const top = () => Math.round(sheet().getBoundingClientRect().top);
        const out = {};
        await wait(1500);
        const rest = top();
        press('pointerdown', 500); press('pointermove', 560);
        out.follows = top() - rest;
        flushSync(() => say('2010'));
        out.redrawn = [top() - rest, sheet().textContent.includes('2010')];
        await wait(150); press('pointerup', 560); await frames(1);
        out.home = moving(sheet()).length > 0;
        await wait(1300);
        out.rests = top() - rest;
        press('pointerdown', 500); press('pointermove', 500 + sheet().offsetHeight * 0.7); press('pointerup', 500 + sheet().offsetHeight * 0.7);
        await wait(1000);
        out.closed = !sheet();

        lab.clear();
        mount(h(App, { keep: true })); await wait(1500);
        press('pointerdown', 500); press('pointermove', 500 + sheet().offsetHeight * 0.7); press('pointerup', 500 + sheet().offsetHeight * 0.7);
        await wait(2200);
        out.kept = top() - rest;
        return out;
      });
      assert.deepEqual(seen, { follows: 60, redrawn: [60, true], home: true, rests: 0, closed: true, kept: 0 });
    });

    test('a sorted table’s rows make room from where they were, again from where they are midway; a filter only hides', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, wait, moving, flushSync } = lab;
        const films = [['Sintel', 3], ['Spring', 9], ['Caminandes', 1], ['Big Buck Bunny', 5]].map(([title, plays]) => ({ title, plays }));
        const columns = [{ key: 'title', header: 'Title', cell: (f) => f.title }, { key: 'plays', header: 'Plays', cell: (f) => String(f.plays) }];
        const App = ({ rows }) => h(Motion, null, h(ui.DataTable, { rows, columns, rowKey: (f) => f.title, filter: true }));
        const t = mount(h(App, { rows: films }));
        await frames(3);
        const rows = () => t.$$('tbody tr');
        const tops = () => Object.fromEntries(rows().map((r) => [r.cells[0].textContent, Math.round(r.getBoundingClientRect().top)]));
        const sort = (i) => flushSync(() => t.$$('.fui-data-table__sort')[i].click());
        const close = (a, b) => Object.keys(a).every((k) => Math.abs(a[k] - b[k]) <= 2);
        const out = {};
        const before = tops();
        sort(1); await null;
        out.first = [rows()[0].cells[0].textContent, close(tops(), before), moving(t.$('tbody')).length > 0];
        await wait(120);
        const midway = tops();
        sort(0); await null;
        out.midway = close(tops(), midway);
        await wait(900);
        out.rests = moving(t.$('tbody')).length;
        t.render(h(App, { rows: films.slice(1) })); await null;
        out.removed = moving(t.$('tbody')).length;
        t.render(h(App, { rows: films })); await null;
        out.added = moving(t.$('tbody')).length;
        return out;
      });
      assert.deepEqual(seen, { first: ['Spring', true, true], midway: true, rests: 0, removed: 0, added: 0 });
    });

    test('pinned rows stay on top and headings keep their place while the rest make room; a sort that new rows join moves them too', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, wait, moving, flushSync } = lab;
        const row = (title, plays, more) => ({ title, plays, ...more });
        const rows = [row('All', 99, { pin: true }), row('Sintel', 3), row('Spring', 9), row('Shorts', 0, { group: true }), row('Caminandes', 1), row('Agent 327', 5)];
        const columns = [{ key: 'title', header: 'Title', cell: (f) => f.title }, { key: 'plays', header: 'Plays', cell: (f) => String(f.plays) }];
        const App = ({ films }) => h(Motion, null, h(ui.PlainTable, { rows: films, columns, rowKey: (f) => f.title, pinned: (f) => !!f.pin, heading: (f) => (f.group ? f.title : null) }));
        const t = mount(h(App, { films: rows }));
        await frames(3);
        const names = (list) => list.map((r) => r.cells[0].textContent).join();
        const all = () => t.$$('tbody tr');
        const movers = () => names(all().filter((r) => moving(r).length));
        const out = {};
        flushSync(() => t.$$('.fui-data-table__sort')[1].click()); await null;
        out.sorted = [names(all()), movers()];
        await wait(900);
        flushSync(() => document.activeElement.blur());
        t.render(h(App, { films: [...rows, row('Cosmos', 3)] })); await null;
        out.joined = [names(all()), movers()];
        await wait(900);
        t.render(h(App, { films: rows.map((f) => (f.title === 'Sintel' ? { ...f, plays: 20 } : f)) })); await null;
        out.overtaken = [names(all()), movers()];
        return out;
      });
      assert.deepEqual(seen.sorted, ['All,Spring,Sintel,Shorts,Agent 327,Caminandes', 'Spring,Sintel,Agent 327,Caminandes']);
      assert.equal(seen.joined[0], 'All,Spring,Sintel,Shorts,Agent 327,Cosmos,Caminandes');
      assert.deepEqual(seen.overtaken, ['All,Sintel,Spring,Shorts,Agent 327,Caminandes', 'Sintel,Spring,Caminandes'], 'the one under the row that left too');
    });

    test('a table marked fm-arrive deals its rows in, those that were there and those that came first', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, moving } = lab;
        const columns = [{ key: 'title', header: 'Title', cell: (f) => f }];
        const App = ({ rows }) => h(Motion, null, h(ui.PlainTable, { rows, columns, rowKey: (f) => f, scrollClassName: 'fm-arrive' }));
        const t = mount(h(App, { rows: [] }));
        const body = () => moving(t.$('tbody')).length;
        await null;
        const out = [body()];
        t.render(h(App, { rows: ['Sintel', 'Spring'] })); await null;
        out.push(body(), getComputedStyle(t.$('tbody tr')).opacity);
        t.render(h(App, { rows: ['Sintel', 'Spring', 'Caminandes'] })); await null;
        out.push(body());
        return out;
      });
      assert.deepEqual(seen, [0, 2, '0', 2]);
    });

    test('a poster develops each picture that arrives, and the sheen on a lit one outlives the picture under it', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames, wait, moving } = lab;
        const picture = (fill) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="30"><rect width="20" height="30" fill="${fill}"/></svg>`)}`;
        const App = ({ src, className = 'fm-develop fm-light' }) => h(Motion, null, h(ui.Poster, { src, name: 'Sintel', size: 'lg', className }));
        const t = mount(h(App, { src: picture('gray') }));
        const out = {};
        const soft = () => moving(t.$('img')).filter((a) => a.effect.getKeyframes()[0].filter?.startsWith('blur')).length;
        const arrives = async () => { for (let i = 0; i < 60 && !soft(); i++) await frames(1); return soft(); };
        out.develops = await arrives();
        t.render(h(App, { src: picture('black') }));
        for (const a of t.box.getAnimations({ subtree: true })) a.cancel();
        out.another = await arrives();
        const box = t.$('.fui-poster'), r = box.getBoundingClientRect();
        const point = (x) => box.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + r.width * x, clientY: r.top + r.height / 2 }));
        point(1); await wait(400);
        out.leans = /rotateY\([1-9]/.test(box.style.transform);
        t.render(h(App, { src: null })); await frames(1); point(0.9); await frames(1);
        out.swapped = [box.children.length, !!box.querySelector('.fui-poster__fallback'), !!box.querySelector('.fm-poster__sheen')];
        t.render(h(App, { src: null, className: '' })); await frames(2);
        out.unmarked = [box.children.length, box.style.transform];
        return out;
      });
      assert.deepEqual(seen, { develops: 1, another: 1, leans: true, swapped: [2, true, true], unmarked: [1, ''] });
    });

    test('a header gathers with what scrolls it, through a new title, and not with a page that scrolls around its box', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames } = lab;
        const App = ({ title, className = 'fm-gathers' }) => h(Motion, null,
          h('div', { className: 'room', style: { height: 300, overflow: 'auto' } }, h(ui.PageHeader, { title, className }), h('div', { style: { height: 2000 } })), h('div', { style: { height: 3000 } }));
        const t = mount(h(App, { title: 'Living room' }));
        const at = () => t.$('.fui-page-header').style.getPropertyValue('--fm-gathered');
        const out = [];
        await frames(1); out.push(at());
        window.scrollTo(0, 200); await frames(3); out.push(at());
        t.$('.room').scrollTop = 45; await frames(3); out.push(at());
        t.render(h(App, { title: 'Kitchen', className: 'fm-gathers wide' })); await frames(1); out.push(at());
        t.render(h(App, { title: 'Kitchen', className: 'wide' })); await frames(1); out.push(at());
        window.scrollTo(0, 0);
        return out;
      });
      assert.deepEqual([seen[0], seen[1], seen[4]], ['0', '0', '']);
      assert.ok(Number(seen[2]) > 0.3 && Number(seen[2]) <= 0.5, `half gathered at half its way: ${seen[2]}`);
      assert.equal(seen[3], seen[2], 'a redraw leaves it as gathered as it was');
    });

    test('a dialog arrives on settle; a drawer slides on glide', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, ui, frames } = lab;
        const names = (el) => el.getAnimations().map((a) => [a.animationName, Math.round(a.effect.getComputedTiming().duration)]);
        mount(h(Motion, null, h(ui.Modal, { open: true, onClose() {}, title: 'Remove Sintel?' }), h(ui.Drawer, { open: true, onClose() {}, title: 'Sintel' })));
        await frames(1);
        return [...document.querySelectorAll('[role="dialog"]')].map(names);
      });
      assert.deepEqual(seen, [[['fm-modal-arrive', 708]], [['fui-drawer-in', 1250]]]);
    });

    test('taken off, FinMotion leaves the page as FinUI drew it; put on twice, as StrictMode does, it is on once', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, StrictMode, ui, frames, wait } = lab;
        const page = h('div', { className: 'page' },
          h(ui.Tabs, { label: 'Film', tabs: [{ key: 'a', label: 'Overview', panel: 'x' }, { key: 'b', label: 'Plays', panel: 'y' }] }),
          h(ui.ProgressBar, { label: 'Sintel', value: 0.4, className: 'fm-film' }),
          h(ui.StatTile, { label: 'Titles', value: '318', className: 'fm-roll' }),
          h(ui.PageHeader, { title: 'Living room', className: 'fm-gathers' }));
        const t = mount(page), bare = t.$('.page').outerHTML;
        // An emptied style, and an id's number, which is another one each time.
        const tidy = (html) => html.replaceAll(' style=""', '').replace(/fui-tabs-\S+?-(tab|panel)/g, 'fui-tabs-$1');
        t.render(h(StrictMode, null, h(Motion, null), page)); await frames(2);
        const worn = ['.fm-tabs__line', '.fm-progress__frames', '.fm-odometer__reels'].map((c) => t.$$(c).length);
        t.render(page); await wait(50);
        return { worn, left: tidy(t.$('.page').outerHTML), bare: tidy(bare) };
      });
      assert.deepEqual(seen.worn, [1, 1, 1]);
      assert.equal(seen.left, seen.bare);
    });

    test('under reduced motion nothing takes time, and everything gets where it goes', async () => {
      await s.reduced(true);
      try {
        const seen = await s.run(async () => {
          const { h, mount, Motion, ui, frames, moving, flushSync } = lab;
          const columns = [{ key: 'n', header: 'Plays', cell: (f) => String(f) }];
          const App = ({ on, value, tab }) => h(Motion, null, h(ui.Toaster),
            h(ui.Toggle, { checked: on, 'aria-label': 'x' }), h(ui.StatTile, { label: 'Rolls', value, className: 'fm-roll' }),
            h(ui.Tabs, { label: 'Film', value: tab, tabs: [{ key: 'a', label: 'Overview', panel: 'x' }, { key: 'b', label: 'Plays', panel: 'y' }] }),
            h(ui.BarChart, { categories: ['Mon'], series: [{ name: 'Plays', values: [3] }], height: 80 }),
            h(ui.PlainTable, { rows: [1, 3, 2], columns, rowKey: (f) => f, scrollClassName: 'fm-arrive' }));
          const t = mount(h(App, { on: false, value: '10', tab: 'a' }));
          await frames(2);
          const out = [moving(document.body).length];
          t.render(h(App, { on: true, value: '25', tab: 'b' }));
          flushSync(() => t.$('.fui-data-table__sort').click());
          const gone = ui.toast({ text: 'Saved.', sticky: true });
          await frames(2);
          const mine = (a) => !(a instanceof CSSTransition);
          out.push(moving(document.body).filter(mine).length, t.$$('.fm-odometer__reels').length, t.$$('.fui-data-table tbody tr').map((r) => r.textContent).join());
          gone(); await lab.wait(200);
          out.push(document.querySelectorAll('.fui-toast').length);
          return out;
        });
        assert.deepEqual(seen, [0, 0, 0, '3,2,1', 0]);
      } finally { await s.reduced(false); }
    });
  });
}
