// Computed styles of what a selector matches on one page, for telling two builds apart when a parity shot differs.
// node tool/styles.mjs <route> <selector> [width] > out.json   (BASE and ADMIN_TOKEN from a `run.sh serve` instance)
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
const [route, selector, width = '390'] = process.argv.slice(2);
const BROWSER = process.env.QA_BROWSER || ['/usr/bin/brave-origin', '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => fs.existsSync(p));
const browser = await puppeteer.launch({ executablePath: BROWSER, headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: Number(width), height: 900 });
await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }]);
await page.setCookie({ name: 'finstats_session', value: process.env.ADMIN_TOKEN, domain: '127.0.0.1', path: '/' });
await page.goto(process.env.BASE + route, { waitUntil: 'networkidle2' });
await new Promise((r) => setTimeout(r, 800));
const out = await page.$$eval(selector, (els) => els.map((e) => { const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); const o = { tag: e.tagName, text: e.textContent.trim().slice(0, 30), box: [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10) };
  for (const p of ['font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'padding', 'margin', 'border', 'min-height', 'height', 'gap', 'display', 'background-color', 'color', 'box-shadow', 'border-radius']) o[p] = cs.getPropertyValue(p); return o; }));
console.log(JSON.stringify(out, null, 1));
await browser.close();
