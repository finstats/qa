// The web app, left open and clicked through, for checks/soak.sh: a page that forgets a timer, a poll or a listener
// when it is left keeps costing CPU in a tab nobody is looking at, and grows with every page visited. Four laps of
// the app's pages by clicking, as a person does (the router intercepts the click), then what is still alive: timers,
// requests in flight, DOM nodes, listeners and the JS heap after a forced garbage collection; then half a minute of
// the dashboard doing nothing, measured in CPU.
//
//   BASE=… TOKEN=… node soak-browser.mjs <route> <route> …
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
import { check, assert, section, finish } from './lib.mjs';

const BASE = process.env.BASE;
const ROUTES = process.argv.slice(2);
const BROWSER = process.env.QA_BROWSER || ['/usr/bin/brave-origin', '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/brave'].find((p) => fs.existsSync(p));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: BROWSER, headless: 'new', args: ['--no-first-run', '--disable-extensions', '--no-sandbox', '--js-flags=--expose-gc'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
await page.evaluateOnNewDocument(() => { try { localStorage.setItem('finstats.welcomed', '1'); } catch { /* none */ } });
// Count what is alive: intervals set and not cleared, timeouts not yet fired or cleared, fetches not yet settled.
await page.evaluateOnNewDocument(() => {
  const intervals = new Set(), timeouts = new Set(); let inflight = 0;
  const si = window.setInterval, ci = window.clearInterval, st = window.setTimeout, ct = window.clearTimeout, f = window.fetch;
  window.setInterval = function (...a) { const id = si.apply(this, a); intervals.add(id); return id; };
  window.clearInterval = function (id) { intervals.delete(id); return ci.call(this, id); };
  window.setTimeout = function (fn, ms, ...rest) {
    const id = st.call(this, (...x) => { timeouts.delete(id); return typeof fn === 'function' ? fn(...x) : undefined; }, ms, ...rest);
    timeouts.add(id); return id;
  };
  window.clearTimeout = function (id) { timeouts.delete(id); return ct.call(this, id); };
  window.fetch = function (...a) { inflight++; return f.apply(this, a).finally(() => { inflight--; }); };
  window.__qaLive = () => ({ intervals: intervals.size, timeouts: timeouts.size, inflight });
});
await page.setCookie({ name: 'finstats_session', value: process.env.TOKEN, domain: new URL(BASE).hostname, path: '/' });
const cdp = await page.createCDPSession();
await cdp.send('Performance.enable');
const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
const settle = () => page.waitForNetworkIdle({ idleTime: 400, timeout: 15000 }).catch(() => {});
const go = async (route) => {
  await page.evaluate((to) => { const a = document.createElement('a'); a.href = to; document.body.append(a); a.click(); a.remove(); }, route);
  await settle();
};

section('The web app, clicked through four times: nothing a page left behind keeps running or growing');
await page.goto(BASE + '/', { waitUntil: 'networkidle2' });
const laps = [];
for (let lap = 1; lap <= 4; lap++) {
  for (const r of ROUTES) await go(r);
  await go('/');
  await wait(1500);
  await cdp.send('HeapProfiler.collectGarbage');
  const m = await metrics();
  laps.push({ ...(await page.evaluate(() => window.__qaLive())), heap: m.JSHeapUsedSize / 1048576, nodes: m.Nodes, listeners: m.JSEventListeners, documents: m.Documents });
}
const fmt = (k, d = 0) => laps.map((l) => l[k].toFixed(d)).join(' → ');
await check(`timers: intervals ${fmt('intervals')}, pending timeouts ${fmt('timeouts')} after each lap of ${ROUTES.length} pages`, async () => {
  const [, second, , last] = laps;
  assert(last.intervals <= second.intervals && last.intervals <= 4, `intervals left running: ${fmt('intervals')}`);
  assert(last.timeouts <= second.timeouts + 2 && last.timeouts <= 12, `timeouts piling up: ${fmt('timeouts')}`);
  assert(last.inflight <= 3, `${last.inflight} requests still in flight on a settled page`);
});
await check(`memory after a collection: heap ${fmt('heap', 1)} MB, DOM nodes ${fmt('nodes')}, listeners ${fmt('listeners')}`, async () => {
  const [, second, , last] = laps;
  assert(last.heap - second.heap <= 4, `the heap grows by lap: ${fmt('heap', 1)} MB`);
  assert(last.nodes - second.nodes <= 1500, `DOM nodes grow by lap: ${fmt('nodes')}; a page's nodes kept after it was left`);
  assert(last.listeners - second.listeners <= 150, `event listeners grow by lap: ${fmt('listeners')}`);
  assert(last.documents <= second.documents + 1, `documents grow by lap: ${fmt('documents')}`);
});

section('The dashboard left open for half a minute');
await go('/');
await wait(3000);
const before = await metrics(); const t0 = Date.now();
await wait(30000);
const after = await metrics(); const secs = (Date.now() - t0) / 1000;
const busy = (after.TaskDuration - before.TaskDuration) / secs;
await check(`it keeps the browser busy ${(busy * 100).toFixed(2)} % of the time (the clock ticks, now-playing is asked every 5 s)`, async () => {
  assert(busy <= 0.03, `an open dashboard keeps the browser busy ${(busy * 100).toFixed(1)} % of the time`);
});

await browser.close();
finish();
