// <IconMotion />, drawn once at an app's root: an icon in anything pressable moves when it is pointed at, wherever and
// whenever it appears, one among words stays still, and what React draws over it does not stop it. A busy one turns until told to stop.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtime, settle } from './render.mjs';

for (const on of ['preact', 'react']) {
  test(`an icon in a button moves on hover, one among words does not, and a redraw does not undo it (${on})`, async () => {
    const { mount, ui, h } = await runtime(on);
    const page = (name, tone) => h('div', {}, h(ui.IconMotion), h('p', {}, h(ui.Icon, { name: 'clock' }), 'two hours'), h(ui.Button, { className: tone }, h(ui.Icon, { name, className: tone })));
    const view = await mount(page('refresh', ''));
    await settle();
    const icon = () => view.root.querySelector('button svg');
    const moves = () => icon().classList.contains('fui-animated-icon') && icon().classList.contains('fui-animated-icon--hover') && [...icon().children].every((shape) => shape.hasAttribute('pathLength'));
    assert.ok(moves(), icon().outerHTML);
    assert.ok(!view.root.querySelector('p svg').classList.contains('fui-animated-icon'));
    await view.render(page('refresh', 'is-new'));
    await settle();
    assert.ok(icon().classList.contains('is-new') && moves(), 'a new class from the app, and it still moves');
    await view.render(page('trash', 'is-new'));
    await settle();
    assert.equal(icon().dataset.icon, 'trash');
    assert.ok(moves(), 'another icon in its place moves too');
    view.unmount();
  });
}

test('a busy icon turns, and stops when it is over', async () => {
  const { mount, ui, h } = await runtime();
  const view = await mount(h(ui.AnimatedIcon, { name: 'refresh', play: 'hover', busy: true }));
  const svg = view.root.querySelector('svg');
  assert.ok(svg.classList.contains('is-busy'));
  await view.render(h(ui.AnimatedIcon, { name: 'refresh', play: 'hover', busy: false }));
  await settle();
  assert.ok(!svg.classList.contains('is-busy'));
  view.unmount();
});
