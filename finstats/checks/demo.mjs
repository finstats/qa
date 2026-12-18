// The published demo (the `demo` branch) as Pages serves it (404.html for any other path): a link to its welcome with a
// `next` that points away, then Skip, must leave the browser on the demo's own site (fifth pass #19). The demo is its own
// copy of the UI and did not get 2.3.1's fix. Ports: DEMO_PORT (8396) and the one after it, a catcher for anything that
// leaves. Never against demo.finstats.no itself.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../package.json', import.meta.url));
const puppeteer = require('puppeteer-core');
const [root, port] = [process.argv[2], Number(process.env.DEMO_PORT || 8396)];
const types = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml' };
const site = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const file = fs.existsSync(p) && fs.statSync(p).isFile() ? p : path.join(root, '404.html');
  res.writeHead(file.endsWith('404.html') && file !== p ? 404 : 200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(port);
let caught = 0;
const catcher = http.createServer((req, res) => { if (req.headers['sec-fetch-mode'] === 'navigate' || req.headers['sec-fetch-dest'] === 'document') caught++; res.end('caught'); }).listen(port + 1);
const browser = await puppeteer.launch({ executablePath: process.env.QA_BROWSER || ['/usr/bin/brave-origin', '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/brave'].find((p) => fs.existsSync(p)), headless: 'new', args: ['--no-sandbox'] });
const results = [];
for (const next of [`/\\127.0.0.1:${port + 1}/pwned`, `/\t/127.0.0.1:${port + 1}/pwned`, `/.//127.0.0.1:${port + 1}/pwned`]) {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/welcome?next=${encodeURIComponent(next)}`, { waitUntil: 'networkidle2' });
  const skip = await page.$$('button');
  let pressed = false;
  for (const b of skip) { const t = await b.evaluate((e) => e.textContent.trim()); if (/^skip/i.test(t)) { await b.click(); pressed = true; break; } }
  await new Promise((r) => setTimeout(r, 1500));
  results.push(`${JSON.stringify(next)} pressed=${pressed} → ${page.url()}`);
  await page.close();
}
await browser.close(); site.close(); catcher.close();
console.log(results.join('\n'));
console.log(caught ? `LEFT THE SITE (${caught} requests caught)` : 'stayed on the site');
process.exit(caught ? 1 : 0);
