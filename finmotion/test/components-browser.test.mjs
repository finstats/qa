// FinMotion's own React pieces (<Odometer>, <Deal>, <Flip>, <Presence>, the hooks) and <Motion> itself, in a real browser, with
// Preact and with React 19, StrictMode's double start among it.
// node --test qa/test/
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { open, REACTS } from './lab/lab.mjs';

for (const which of Object.keys(REACTS)) {
  describe(`FinMotion’s pieces, with ${which}`, () => {
    let s;
    before(async () => { s = await open(which); });
    after(() => s?.close());

    test('<Motion> moves what is there and what comes, in a portal too, with only the parts it is given, and stops when it goes', async () => {
      const seen = await s.run(async () => {
        const { h, mount, createPortal, Motion, PARTS, ui, frames, moving } = lab;
        const tabs = h(ui.Tabs, { label: 'Film', tabs: [{ key: 'a', label: 'Overview', panel: 'x' }] });
        const lines = () => document.querySelectorAll('.fm-tabs__line').length;
        const film = h(ui.ProgressBar, { label: 'Sintel', value: 0.3, className: 'fm-film' });
        const only = PARTS.filter((part) => part.name !== 'tabs');
        const out = [];
        const t = mount(h('div', null, tabs)); await frames(1); out.push(lines());
        t.render(h('div', null, tabs, h(Motion))); out.push(lines());
        t.render(h('div', null, tabs, h(Motion), createPortal(h('div', { className: 'lab' }, tabs), document.body))); await null; out.push(lines());
        t.render(h('div', null, tabs, h(Motion, { parts: only }), film)); await null; out.push(lines(), t.$$('.fm-progress__frames').length);
        const strip = t.$('.fm-progress__frames');
        t.render(h('div', null, tabs, h(Motion, { parts: [...only] }), film)); await null; out.push(strip === t.$('.fm-progress__frames'));   // the same parts, in another array
        t.render(h('div', null, tabs, h(Motion, { parts: [...only] }), film, h(Motion))); await null; out.push(lines(), t.$$('.fm-progress__frames').length);   // twice on a page is once
        t.render(h('div', null, tabs, film)); await null; out.push(t.$$('.fm-progress__frames').length, moving(t.box).length);
        return out;
      });
      assert.deepEqual(seen, [0, 1, 2, 0, 1, true, 1, 1, 0, 0]);
    });

    test('<Motion> sets the pace from FinUI’s Motion choice, and again when a stylesheet brings another', async () => {
      const seen = await s.run(async () => {
        const { h, mount, Motion, spring, useSpring, frames } = lab;
        const Says = () => h('output', null, useSpring('snap').duration);
        const t = mount(h(Motion, null, h(Says)));
        const out = [t.$('output').textContent];
        const link = document.createElement('link');
        link.rel = 'stylesheet'; link.href = `data:text/css,${encodeURIComponent(':root { --ease: 300ms ease; }')}`;
        await new Promise((resolve) => { link.onload = resolve; document.head.append(link); });
        await frames(2);
        out.push(spring('snap').duration, t.$('output').textContent);
        link.remove(); lab.pace(); await frames(2);
        out.push(t.$('output').textContent);
        return out;
      });
      assert.deepEqual(seen, ['433', 866, '866', '433']);
    });

    test('<Odometer> rolls up from `from` when first seen, and to every new value; its text is always the value', async () => {
      const seen = await s.run(async () => {
        const { h, mount, StrictMode, Odometer, frames, wait, moving } = lab;
        const App = (props) => h(StrictMode, null, h(Odometer, { from: 0, title: 'Plays', className: 'big', ...props }));
        const t = mount(h(App, { value: '1,284' }));
        const now = () => [t.$('.fm-odometer').textContent, t.$$('.fm-odometer__reels').length, moving(t.box).length];
        const from = () => t.$$('.fm-odometer__reel').map((r) => r.getAnimations()[0]?.effect.getKeyframes()[0].transform.match(/-?\d+/)[0]).join();
        const out = { first: [...now(), from()] };
        t.render(h(App, { value: '1,284', title: 'All plays' }));
        out.same = now();
        t.render(h(App, { value: '1,291' }));
        out.next = [...now(), from()];
        await wait(1700);
        out.rests = t.box.innerHTML;
        t.render(h(App, { value: 7 })); t.render(h('p', null, 'gone')); await frames(2);
        out.gone = t.box.innerHTML;
        return out;
      });
      assert.deepEqual(seen.first, ['1,284', 1, 4, '-10,-10,-10,-10'], 'from 0, at once, and once over');
      assert.deepEqual(seen.same, ['1,284', 1, 4], 'the same value drawn again goes on rolling');
      assert.deepEqual(seen.next, ['1,291', 1, 2, ',,-18,-14'], 'only the digits that change, from those that were there');
      assert.equal(seen.rests, '<span title="Plays" class="fm-odometer big">1,291</span>');
      assert.equal(seen.gone, '<p>gone</p>');
    });

    test('<Deal> deals its children in one after another, and one that comes later as it comes', async () => {
      const seen = await s.run(async () => {
        const { h, mount, StrictMode, Deal, wait } = lab;
        const App = ({ films }) => h(StrictMode, null, h(Deal, { as: 'ul', className: 'films' }, films.map((f) => h('li', { key: f }, f))));
        const t = mount(h(App, { films: ['Sintel', 'Spring', 'Caminandes'] }));
        const delays = () => t.$$('li').map((li) => li.getAnimations().map((a) => Math.round(a.effect.getTiming().delay)));
        const out = [delays(), getComputedStyle(t.$('li')).opacity];
        t.render(h(App, { films: ['Agent 327', 'Sintel', 'Spring', 'Caminandes'] }));
        out.push(delays());
        await wait(1500);
        out.push(delays(), t.$('ul').outerHTML);
        return out;
      });
      assert.deepEqual(seen[0], [[0], [80], [160]]);
      assert.equal(seen[1], '0', 'nothing is painted before it is dealt');
      assert.deepEqual(seen[2], [[0], [0], [80], [160]]);
      assert.deepEqual(seen[3], [[], [], [], []]);
      assert.equal(seen[4], '<ul class="films"><li>Agent 327</li><li>Sintel</li><li>Spring</li><li>Caminandes</li></ul>');
    });

    test('<Flip> moves each child from where it was: reordered, making room, and caught midway', async () => {
      const seen = await s.run(async () => {
        const { h, mount, StrictMode, Flip, frames, wait } = lab;
        const App = ({ order }) => h(StrictMode, null, h(Flip, { as: 'ol' }, [...order].map((c) => h('li', { key: c, style: { height: 40 } }, c))));
        const t = mount(h(App, { order: 'abc' }));
        await frames(2);
        const tops = () => Object.fromEntries(t.$$('li').map((li) => [li.textContent, Math.round(li.getBoundingClientRect().top - t.$('ol').getBoundingClientRect().top)]));
        const out = { before: tops() };
        t.render(h(App, { order: 'cab' })); await null;
        out.reordered = tops();
        await wait(150);
        const midway = tops();
        t.render(h(App, { order: 'bca' })); await null;
        out.midway = Object.entries(tops()).every(([k, top]) => Math.abs(top - midway[k]) <= 2);
        await wait(1000);
        out.after = tops();
        t.render(h(App, { order: 'ca' })); await null;
        out.room = tops();
        await wait(1000);
        out.still = tops();
        return out;
      });
      assert.deepEqual(seen.before, { a: 0, b: 40, c: 80 });
      assert.deepEqual(seen.reordered, seen.before, 'everything still where it was, on its way');
      assert.equal(seen.midway, true);
      assert.deepEqual(seen.after, { b: 0, c: 40, a: 80 });
      assert.deepEqual(seen.room, { c: 40, a: 80 });
      assert.deepEqual(seen.still, { c: 0, a: 40 });
    });

    test('<Presence> keeps what leaves until it has left, with what it last said, and takes it back when called midway', async () => {
      const seen = await s.run(async () => {
        const { h, mount, StrictMode, Presence, frames, wait, moving } = lab;
        const App = ({ words }) => h(StrictMode, null, h(Presence, { show: !!words, className: 'note' }, words && h('p', null, words)));
        const t = mount(h(App, { words: 'Saved.' }));
        const now = () => [t.box.textContent, moving(t.box).length > 0];
        const opacity = () => Number(getComputedStyle(t.$('.note')).opacity);
        const out = [now()];
        t.render(h(App, { words: null })); out.push(now(), t.$('.note').inert);
        await wait(90);
        const midway = opacity();
        t.render(h(App, { words: 'Saved again.' })); out.push(now(), midway < 1 && Math.abs(opacity() - midway) < 0.02);
        await wait(900); out.push(opacity(), t.box.innerHTML);
        t.render(h(App, { words: '' })); await wait(500); out.push(t.box.innerHTML);
        t.render(h(App, { words: 'Back.' })); out.push(now(), opacity() < 0.1);
        await frames(1);
        return out;
      });
      assert.deepEqual(seen, [
        ['Saved.', false], ['Saved.', true], true, ['Saved again.', true], true, 1, '<div class="note"><p>Saved again.</p></div>', '', ['Back.', true], true,
      ]);
    });

    test('the hooks: what is played, what follows with the newest way to paint it, and what enters once', async () => {
      const seen = await s.run(async () => {
        const { h, mount, usePlay, useFollower, useWhenSeen, play, wait, moving } = lab;
        const painted = [];
        let pressed, follow, entered = 0, left = 0;
        function App({ name }) {
          const [card, playIt] = usePlay();
          const seen = useWhenSeen((el) => { entered += 1; play(el, [{ opacity: 0 }, { opacity: 1 }], 'glide'); return () => { left += 1; }; });
          follow = useFollower({ x: 0 }, ({ x }) => painted.push([name, x]), 'snap');
          pressed = () => playIt([{ scale: 0.9 }, { scale: 1 }], 'snap');
          return h('div', null, h('div', { ref: card, className: 'card' }), h('p', { ref: seen }, name));
        }
        const t = mount(h(App, { name: 'one' }));
        const out = { entered: [entered, moving(t.$('p')).length] };
        out.played = [pressed() instanceof Animation, moving(t.$('.card')).length];
        follow.to({ x: 100 });
        await wait(60);
        t.render(h(App, { name: 'two' }));
        await wait(900);
        out.first = painted[0][0]; out.last = painted.at(-1); out.frames = painted.length > 10;
        t.render(h('p')); follow.to({ x: 0 });
        out.after = [entered, left, pressed() ?? 'nothing to play on'];
        follow.stop();
        return out;
      });
      assert.deepEqual(seen, { entered: [1, 1], played: [true, 1], first: 'one', last: ['two', 100], frames: true, after: [1, 1, 'nothing to play on'] });
    });

    test('under reduced motion every piece is where it goes, at once', async () => {
      await s.reduced(true);
      try {
        const seen = await s.run(async () => {
          const { h, mount, Odometer, Deal, Flip, Presence, frames, moving, useSpring } = lab;
          const Says = () => h('output', null, useSpring('glide').duration);
          const App = ({ n, order, show }) => h('div', null, h(Says), h(Odometer, { value: n, from: 0 }), h(Deal, null, h('i', null, 'a')), h(Flip, null, [...order].map((c) => h('p', { key: c }, c))), h(Presence, { show }, 'here'));
          const t = mount(h(App, { n: 12, order: 'abc', show: true }));
          const out = [moving(t.box).length, t.$('output').textContent];
          t.render(h(App, { n: 34, order: 'cab', show: false })); await frames(3);
          out.push(moving(t.box).length, t.box.textContent);
          return out;
        });
        assert.deepEqual(seen, [0, '0', 0, '034acab']);
      } finally { await s.reduced(false); }
    });
  });
}
