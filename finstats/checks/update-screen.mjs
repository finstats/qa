// The update's screen in a real browser, through a real update (checks/upgrade.sh starts and stops finstats around it).
//   update-screen.mjs through <address> <session token>   opened while it runs: what it shows on the way, and that it opens the app by itself
//   update-screen.mjs stopped <address> <session token>   one that stopped: what it says, and that Try again tries again
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const [what, base, token] = process.argv.slice(2);
const executablePath = process.env.QA_BROWSER || ['/usr/bin/brave-origin', '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/brave'].find((p) => fs.existsSync(p));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath, headless: 'new', args: ['--no-first-run', '--disable-extensions', '--no-sandbox'] });
const wrong = [], problems = [], hold = (yes, why) => { if (!yes) wrong.push(why); };

/** The screen as it stands: null when it is not there. */
const screen = (page) => page.evaluate(() => {
  if (!document.querySelector('.update-page')) return null;
  const text = (q) => document.querySelector(q)?.textContent.trim() ?? null;
  return { title: text('.update-title'), versions: text('.update-versions'), percent: Number(document.querySelector('.update-bar').getAttribute('aria-valuenow')), shown: text('.update-percent__n'), eta: text('.update-eta__value'),
    steps: [...document.querySelectorAll('.update-step')].map((s) => s.className.replace('update-step is-', '')), meta: text('.is-running .update-step__meta'), marks: document.querySelectorAll('.update-step__mark [role="img"][aria-label]').length,
    alert: text('[role="alert"]'), button: document.querySelector('[role="alert"] button')?.disabled ?? null, caption: text('.update-caption'), styled: getComputedStyle(document.querySelector('.update-bar')).display };
}).catch(() => null);

try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(m.text()); });
  // The browser's own page, where nobody answered yet, has no storage.
  await page.evaluateOnNewDocument(() => { try { localStorage.setItem('finstats.welcomed', '1'); localStorage.setItem('finstats.language', 'en-GB'); } catch { /* none */ } });
  await page.setCookie({ name: 'finstats_session', value: token, domain: '127.0.0.1', path: '/' });
  const address = `${base}/activity?days=0`;

  if (what === 'through') {
    console.log('ready');   // the browser is up: finstats may start
    const end = Date.now() + 60_000;
    for (let there = null; !there && Date.now() < end;) {
      there = await page.goto(address, { waitUntil: 'domcontentloaded' }).then(() => page.waitForSelector('.update-page, #app', { timeout: 5000 })).then((e) => e.evaluate((x) => x.id || 'screen')).catch(() => null);
      if (there === 'app') wrong.push('the update was over before the screen was seen');
      if (!there) await wait(30);   // nobody answers there yet
    }
    const seen = [];
    for (let now; (now = await screen(page)) && Date.now() < end; await wait(60)) seen.push(now);
    const running = seen.filter((s) => s.title && !/ready/i.test(s.title)), order = { waiting: 0, running: 1, done: 2 };
    hold(running.length > 3, `the screen was seen only ${running.length} times while it ran`);
    hold(running.every((s) => s.steps.length === 7 && s.marks === 7), 'a step is missing, or its mark has no name');
    hold(seen.every((s, i) => !i || s.percent >= seen[i - 1].percent), `the bar went back: ${seen.map((s) => s.percent).join(' ')}`);
    hold(seen.every((s, i) => !i || s.steps.every((x, k) => order[x] >= order[seen[i - 1].steps[k]])), 'a step went back');
    hold(running.some((s) => s.percent > 0 && s.percent < 100 && s.shown === String(s.percent)), `the share in large and in the bar differ, or never moved: ${running.map((s) => `${s.shown}/${s.percent}`).join(' ')}`);
    hold(running.some((s) => /\d.* of .*\d/.test(s.meta || '')), `somebody signed in is never told how many: ${[...new Set(running.map((s) => s.meta))].join(' | ')}`);
    hold(/\d+\.\d+\.\d+ → \d+\.\d+\.\d+/.test(seen[0]?.versions || ''), `the versions: ${seen[0]?.versions}`);
    hold(seen.some((s) => /ready/i.test(s.title || '') && s.percent === 100 && s.steps.every((x) => x === 'done')), `it never said it was done: ${[...new Set(seen.map((s) => s.title))].join(' | ')}`);
    hold(seen.every((s) => s.alert === null), 'it said something failed');
    await page.waitForFunction(() => document.querySelector('#app main')?.innerText.trim().length > 20, { timeout: 20000 }).catch(() => wrong.push('the app did not open by itself'));
    // Somebody never welcomed is asked that first, and then sent where they were going.
    hold([address, `${base}/welcome?next=${encodeURIComponent(address.replace(base, ''))}`].includes(page.url()), `it opened ${page.url()}, not the page that was asked for`);
    if (!wrong.length) console.log(`ok seen ${seen.length} times, ${new Set(running.map((s) => s.percent)).size} shares on the way`);
  } else {
    await page.goto(address, { waitUntil: 'domcontentloaded' });
    const until = async (is, why) => { const end = Date.now() + 8000; let now; while (!is(now = await screen(page))) { if (Date.now() > end) { wrong.push(`${why}: ${JSON.stringify(now)}`); break; } await wait(40); } return now; };
    const first = await until((s) => s?.alert, 'it says nothing of having stopped');
    hold(first?.steps.filter((x) => x === 'failed').length === 1, `one step failed: ${first?.steps}`);
    hold(first?.button === false, 'there is no Try again to press');
    hold(first?.shown === null, 'a share of it still stands there in large');
    const asked = page.waitForResponse((r) => r.url().endsWith('/api/update/retry'), { timeout: 8000 }).catch(() => null);
    await page.click('[role="alert"] button').catch((e) => wrong.push(e.message));
    const answer = await asked; hold(answer?.status() === 202, `Try again asked for nothing, or was refused: ${answer?.status()}`);
    await until((s) => s?.alert && s.button === false, 'after trying again it does not say how it went');
    if (!wrong.length) console.log(`ok ${first.alert.slice(0, 120)}`);
  }
  hold(!problems.length, problems.join('; '));
} catch (e) { wrong.push(e.message); } finally { await browser.close(); }
if (wrong.length) console.log(wrong.join('\n'));
process.exit(wrong.length ? 1 : 0);
