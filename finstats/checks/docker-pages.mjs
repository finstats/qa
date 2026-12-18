// Signed-in pages out of the built image: the web UI is made while the image is, so a script it lacks, or one its page
// names wrongly, shows nowhere else. Usage: docker-pages.mjs <address> <session token>
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const [base, token] = process.argv.slice(2);
const executablePath = process.env.QA_BROWSER || ['/usr/bin/brave-origin', '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/brave'].find((p) => fs.existsSync(p));
const browser = await puppeteer.launch({ executablePath, headless: 'new', args: ['--no-first-run', '--disable-extensions', '--no-sandbox'] });
const bad = [], scripts = new Set();
// What stands on the page once it is drawn, its own words and not a menu's.
const PAGES = [
  ['finstats', '/', /Watch time/], ['finstats', '/activity?days=0', /Big Buck Bunny/], ['finstats', '/settings/appearance', /Language/], ['finstats', '/changelog', /2\.0\.0|New/],
  ['simple', '/', /Big Buck Bunny|Watch Statistics/i], ['simple', '/history', /Big Buck Bunny/], ['simple', '/settings/appearance', /Language/], ['simple', '/licenses', /GPL/],
];
try {
  for (const [layout, route, says] of PAGES) {
    // A container that has just started changed the network, and Chromium drops what is under way: opened again then.
    for (let tries = 1; ; tries++) {
      const ctx = await browser.createBrowserContext(), page = await ctx.newPage(), problems = [];
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('requestfailed', (r) => { if (r.url().includes('/assets/')) problems.push(`${r.failure()?.errorText} ${r.url().replace(base, '')}`); });
      page.on('response', (r) => { const at = r.url().replace(base, ''); if (!at.startsWith('/assets/')) return; if (r.status() >= 400) problems.push(`${r.status()} ${at}`); if (at.startsWith('/assets/js/')) scripts.add(at); });
      await page.evaluateOnNewDocument((l) => { localStorage.setItem('finstats.welcomed', '1'); localStorage.setItem('finstats.language', 'en-GB'); localStorage.setItem('finstats.layout', l); }, layout);
      await page.setCookie({ name: 'finstats_session', value: token, domain: '127.0.0.1', path: '/' });
      await page.goto(base + route, { waitUntil: 'load', timeout: 30000 }).catch((e) => problems.push(e.message));
      const drawn = await page.waitForFunction((re) => new RegExp(re, 'i').test(document.querySelector('main')?.innerText || ''), { timeout: 10000 }, says.source).then(() => true, () => false);
      if (!drawn) problems.push(`its page says: ${await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 160)).catch(() => 'nothing')}`);
      await ctx.close();
      if (!problems.length) break;
      if (tries < 4 && problems.some((p) => /ERR_NETWORK_CHANGED/.test(p))) { await new Promise((r) => setTimeout(r, 2000)); continue; }
      bad.push(`${route} (${layout}): ${problems.slice(0, 3).join('; ')}`);
      break;
    }
  }
  if (scripts.size < 8) bad.push(`only ${scripts.size} scripts were loaded`);
} finally { await browser.close(); }
console.log(bad.length ? bad.join('\n') : `${PAGES.length} pages, ${scripts.size} scripts`);
process.exit(bad.length ? 1 : 0);
