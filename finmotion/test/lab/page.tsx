// The page the browser tests run in: FinMotion's pieces, FinUI's components and React (or Preact in its name) on
// `window.lab`, with a few ways to look at something while it moves.
import * as React from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import * as deal from '@/components/motion/deal';
import * as flip from '@/components/motion/flip';
import * as hooks from '@/components/motion/hooks';
import * as motion from '@/components/motion/motion';
import * as odometer from '@/components/motion/odometer';
import * as presence from '@/components/motion/presence';
import * as ui from 'lab:finui';

const errors: string[] = [];
addEventListener('error', (e) => errors.push(String(e.error?.stack || e.message)));
addEventListener('unhandledrejection', (e) => errors.push(String(e.reason?.stack || e.reason)));
const { error } = console;
console.error = (...said) => {
  errors.push(said.map(String).join(' '));
  error(...said);
};

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const roots: ReturnType<typeof createRoot>[] = [];

Object.assign(window, {
  lab: {
    ...React, h: React.createElement, createPortal, flushSync, ui, errors,
    ...motion, ...odometer, ...deal, ...flip, ...presence, ...hooks,

    /** Draws `element` in a box of its own; `.render(next)` draws it again, done when it answers. */
    mount(element: React.ReactNode) {
      const box = document.createElement('div');
      box.className = 'lab';
      document.body.append(box);
      const root = createRoot(box);
      roots.push(root);
      const render = (next: React.ReactNode) => flushSync(() => root.render(next));
      render(element);
      return {
        box, render,
        $: (s: string) => box.querySelector(s),
        $$: (s: string) => [...box.querySelectorAll(s)],
      };
    },
    /** Takes everything off the page again. */
    clear() {
      for (const root of roots.splice(0)) flushSync(() => root.unmount());
      for (const box of document.querySelectorAll('.lab')) box.remove();
    },
    async frames(n = 1) { for (let i = 0; i < n; i++) await frame(); },
    wait: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    /** What `look()` says at every frame for `ms`. */
    async film(look: () => unknown, ms: number) {
      const seen = [];
      for (const t0 = performance.now(); performance.now() - t0 < ms;) {
        await frame();
        seen.push(look());
      }
      return seen;
    },
    /** What is moving under `el` that takes time. */
    moving: (el: Element | null) => (el
      ? el.getAnimations({ subtree: true }).filter((a) => Number(a.effect!.getComputedTiming().duration) > 1)
      : []),
  },
});
