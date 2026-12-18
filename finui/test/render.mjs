// FinUI's components on a page: jsdom for the page, and the components bundled as an app bundles them, on Preact (as the
// site and FinStats do) or on React itself (as somebody who installs FinUI does). Importing this puts window, document and
// what else a browser gives in place, so a test file is one page. A pure rule needs none of it: load() in files.mjs.
//
//   const { mount, ui, h } = await runtime();              // or runtime('react')
//   const view = await mount(h(ui.Toggle, { checked: true }));
//   view.root.querySelector('button').click(); await settle();
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
const { bundle } = await from('tools/bundle.mjs');
import { registry, ROOT } from './files.mjs';
import { from } from '../finui.mjs';

// ---------------------------------------------------------------- the page

const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
export const { window } = dom;
export const { document } = window;

// What jsdom has not: layout (every box is where `at` puts it, 100 by 20 at the corner unless told otherwise), observers
// that never fire, animations that are over at once, and no wish for less motion.
const boxes = new WeakMap();
/** Puts an element somewhere: at(row, { top: 400, height: 40 }). */
export const at = (element, box) => boxes.set(element, box);
const boxOf = (element) => {
  const { left = 0, top = 0, width = 100, height = 20 } = boxes.get(element) ?? {};
  return { left, top, width, height, x: left, y: top, right: left + width, bottom: top + height };
};
const { HTMLElement, Element } = window;
Element.prototype.getBoundingClientRect = function () { return boxOf(this); };
Element.prototype.getClientRects = function () { return this.closest('[hidden]') ? [] : [boxOf(this)]; };
Element.prototype.scrollIntoView = function () {};
Element.prototype.animate = () => ({ finished: Promise.resolve(), cancel() {}, finish() {}, onfinish: null, addEventListener(_, done) { setTimeout(done); } });
Element.prototype.getAnimations = () => [];
HTMLElement.prototype.setPointerCapture = () => {};
HTMLElement.prototype.releasePointerCapture = () => {};
HTMLElement.prototype.scrollTo = function ({ left = this.scrollLeft, top = this.scrollTop }) { Object.assign(this, { scrollLeft: left, scrollTop: top }); };
for (const [side, of] of [['offsetWidth', 'width'], ['offsetHeight', 'height'], ['clientWidth', 'width'], ['clientHeight', 'height']]) {
  Object.defineProperty(HTMLElement.prototype, side, { configurable: true, get() { return boxOf(this)[of]; } });
}
let still = false;
/** Whether the device asks for no motion. */
export const stillness = (on) => { still = on; };
window.matchMedia = (query) => ({ matches: query.includes('reduced-motion') && still, media: query, addEventListener() {}, removeEventListener() {} });
window.scrollTo = () => {};
class Observer { observe() {} unobserve() {} disconnect() {} }
window.ResizeObserver ??= Observer;
window.IntersectionObserver ??= Observer;

// Each name of the page's, as a script in it reads them. Node's own navigator, performance and timers stay.
for (const name of Object.getOwnPropertyNames(window)) if (!(name in globalThis)) globalThis[name] = window[name];
for (const name of ['window', 'document', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'AbortController', 'AbortSignal', 'matchMedia', 'ResizeObserver', 'IntersectionObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle']) globalThis[name] = window[name];
globalThis.self = globalThis;

// ---------------------------------------------------------------- the components on it

const SCRATCH = path.join(import.meta.dirname, '../node_modules/.cache');
const names = registry.components.map((c) => c.name);
const ENTRY = `
  export { createElement as h, Fragment, useState, useRef } from 'react';
  export { createRoot } from 'react-dom/client';
  export { flushSync } from 'react-dom';
  export * as i18n from '@/lib/i18n';
  ${names.map((name) => `import * as ui_${name.replaceAll('-', '_')} from '@/components/ui/${name}';`).join('\n  ')}
  export const modules = { ${names.map((name) => `'${name}': ui_${name.replaceAll('-', '_')}`).join(', ')} };
  export { COMPONENTS } from 'finui:components';
  export { BLOCKS } from '@/blocks';
`;
const running = {};

/** FinUI on one of the two: 'preact' or 'react'. `ui` holds every component by its name. */
export const runtime = (on = 'preact') => (running[on] ??= start(on));

async function start(on) {
  fs.mkdirSync(SCRATCH, { recursive: true });
  const outfile = path.join(SCRATCH, `finui-${on}-${process.pid}.mjs`);
  await bundle({
    stdin: { contents: ENTRY, resolveDir: ROOT, loader: 'ts' },
    outfile,
    platform: 'browser',
    // React from where FinUI's package.json pins it, so it is the one a test means.
    ...(on === 'react' && { alias: {}, define: { 'process.env.NODE_ENV': '"development"' }, nodePaths: [path.dirname(path.dirname(createRequire(path.join(ROOT, 'package.json')).resolve('react/package.json')))] }),
  });
  try {
    const { modules, createRoot, flushSync, ...rest } = await import(outfile);
    const ui = Object.assign({}, ...Object.values(modules).map((m) => Object.fromEntries(Object.entries(m).filter(([name]) => /^[A-Z]/.test(name)))));
    const mount = async (element, into = document.body) => {
      const root = document.createElement('div');
      into.append(root);
      const tree = createRoot(root);
      flushSync(() => tree.render(element));
      await settle();
      return {
        root,
        render: async (next) => { flushSync(() => tree.render(next)); await settle(); },
        unmount: () => { tree.unmount(); root.remove(); },
      };
    };
    return { ...rest, modules, ui, mount };
  } finally {
    fs.rmSync(outfile);
  }
}

// ---------------------------------------------------------------- time, and somebody at the page

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Renders and effects done, and two frames gone by. */
export const settle = () => sleep(40);

const fire = async (target, event) => { target.dispatchEvent(event); await settle(); return event; };
const how = { bubbles: true, cancelable: true };
export const click = (target, init = {}) => fire(target, new window.MouseEvent('click', { ...how, detail: 1, ...init }));
/** A key, on what has the focus unless told otherwise. */
export const press = (key, { on = document.activeElement ?? document.body, ...init } = {}) => fire(on, new window.KeyboardEvent('keydown', { ...how, key, ...init }));
export const type = async (input, text) => {
  // As a browser does it: past React's own record of the value.
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, text);
  await fire(input, new window.Event('input', how));
};
/** A pointer event at a time of its own: pointer(grip, 'pointermove', { clientY: 200, at: 100 }). */
export const pointer = (target, kind, { at: time, ...init } = {}) => {
  const event = new window.MouseEvent(kind, { ...how, ...init });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: init.pointerType ?? 'touch' }, ...(time !== undefined && { timeStamp: { value: time } }) });
  return fire(target, event);
};

/** What the console was told of while `run` went on: React says there what it was given wrong. */
export async function complaints(run) {
  const said = [];
  const { error, warn } = console;
  console.error = (...words) => said.push(words.map(String).join(' '));
  console.warn = console.error;
  try { await run(); } finally { Object.assign(console, { error, warn }); }
  return said;
}
