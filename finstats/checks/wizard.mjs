// The setup wizard in a real browser, on an install nobody has set up: what somebody types, wrong and then right.
// firstrun.sh drives the same endpoints with curl; this is the page in front of them, which nothing else ever opened.
// Environment: BASE (the unconfigured finstats), JF_PORT (its pretend Jellyfin), PASSWORD (the mock's password),
// SETUP_CODE (the one-time code finstats wrote to its log).
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
import { check, assert, eq, finish } from './lib.mjs';

const BASE = process.env.BASE, JF = process.env.JF_PORT, PASSWORD = process.env.PASSWORD, CODE = process.env.SETUP_CODE;
const BROWSER = process.env.QA_BROWSER || ['/usr/bin/brave-origin', '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/brave'].find((p) => fs.existsSync(p));
if (!BROWSER) { console.log('  no Chromium-family browser found; set QA_BROWSER=/path/to/browser'); process.exit(1); }

const browser = await puppeteer.launch({ executablePath: BROWSER, headless: 'new', args: ['--no-first-run', '--disable-extensions', '--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const text = () => page.evaluate(() => document.body.innerText);
async function until(probe, what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    let got; try { got = await probe(); } catch { got = false; }
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
const says = (words, what) => until(async () => (await text()).includes(words), what || `"${words}"`).catch(async (e) => { throw new Error(`${e.message}; the page says: ${(await text()).replace(/\s+/g, ' ').slice(0, 400)}`); });
const typeInto = async (sel, value) => { await page.$eval(sel, (e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); }); if (value) await page.type(sel, value); };
const submit = (formOf) => page.$eval(formOf, (e) => e.closest('form').querySelector('button[type="submit"]').click());
const locked = () => page.$eval('#username', (e) => !!e.closest('form').hidden);

await check('an install nobody has set up opens on the wizard, whatever address is asked for', async () => {
  await page.goto(`${BASE}/users`, { waitUntil: 'networkidle2' });
  await until(async () => (await page.evaluate(() => location.pathname)) === '/setup', 'the wizard');
  await says('Connect to Jellyfin');
  eq(await locked(), true, 'signing in is offered before the connection was tested');
  eq(await page.evaluate(() => document.activeElement && document.activeElement.id), 'setup-code', 'the cursor is not in the setup code');
});

await check('the code from the log comes first: none, or a wrong one, is said and unlocks nothing', async () => {
  assert(CODE, 'no setup code was found in the log');
  eq(await page.$eval('#setup-code', (e) => e.closest('form') === document.querySelector('#jf-url').closest('form')), true, 'the code is not asked with the address');
  await typeInto('#setup-code', ''); await typeInto('#jf-url', `127.0.0.1:${JF}`); await submit('#jf-url');
  await says('Enter the setup code', 'a missing code to be named');
  await typeInto('#setup-code', 'AAAA-AAAA'); await submit('#jf-url');
  await says('That isn’t the setup code', 'a wrong code to be named');
  eq(await locked(), true, 'a wrong code unlocked signing in');
  await typeInto('#setup-code', CODE.toLowerCase());
});

await check('an address that is not one, and one with nothing behind it, are each explained and unlock nothing', async () => {
  await typeInto('#jf-url', ''); await submit('#jf-url');
  await says('Enter the address of your Jellyfin server', 'an empty address to be named');
  // Chrome takes spaces in a host for an address of sorts, so the page must not lean on the browser's parser alone.
  await typeInto('#jf-url', 'not an address at all'); await submit('#jf-url');
  await says('doesn’t look like a web address', 'a non-address to be named');
  assert(!(await text()).includes('Couldn’t connect'), 'an address that is not one was reported as a failed connection');
  await typeInto('#jf-url', '127.0.0.1:1'); await submit('#jf-url');
  await says('Couldn’t connect', 'an address with nothing behind it to be named');
  // One sentence each: what went wrong, said whole, then what to do.
  assert(/Couldn’t connect: [^]*?[.!?] Check the address and that Jellyfin is running\./.test(await text()), `the message runs on: ${(await text()).match(/Couldn’t connect[^\n]*/)}`);
  eq(await page.$eval('#jf-url', (e) => e.value), 'http://127.0.0.1:1', 'the scheme was not added to an address typed without one');
  eq(await locked(), true, 'a failed test unlocked signing in');
});

await check('a working address typed without http:// and with a slash is tidied, tested, and named by the server', async () => {
  await typeInto('#jf-url', `127.0.0.1:${JF}/`); await submit('#jf-url');
  await says('Connected to', 'the connection to be confirmed');
  assert((await text()).includes('Home Cinema'), 'the server is not named by its own name');
  eq(await page.$eval('#jf-url', (e) => e.value), `http://127.0.0.1:${JF}`, 'the address was not tidied');
  eq(await locked(), false, 'signing in stayed locked after a good test');
  eq(await page.evaluate(() => document.activeElement && document.activeElement.id), 'username', 'the cursor did not move on to the username');
  // Changing the address takes the test back: the sign-in was for the address that was tested.
  await page.type('#jf-url', 'x');
  eq(await locked(), true, 'the address changed and signing in stayed open');
  await typeInto('#jf-url', `http://127.0.0.1:${JF}`); await submit('#jf-url');
  await says('Connected to');
});

await check('signing in: no name, a wrong password and an account that is not an administrator are each said, and nothing is set up', async () => {
  await typeInto('#username', ''); await typeInto('#password', 'x'); await submit('#username');
  await says('Enter your Jellyfin username.');
  await typeInto('#username', 'alex'); await typeInto('#password', 'not-the-password'); await submit('#username');
  await says('Wrong username or password.');
  await typeInto('#username', 'sam'); await typeInto('#password', PASSWORD); await submit('#username');
  await says('isn’t a Jellyfin administrator', 'a non-administrator to be turned away');
  eq((await (await fetch(`${BASE}/api/status`)).json()).configured, false, 'a refused sign-in set finstats up');
});

await check('the administrator finishes it, and the same card goes on with the welcome: the setup steps done above it', async () => {
  await typeInto('#username', 'alex'); await typeInto('#password', PASSWORD); await submit('#username');
  await until(() => page.$('#w-language'), 'the welcome’s language step');
  eq(await page.evaluate(() => location.pathname), '/welcome');
  eq(await page.$$eval('.wizard-step.is-done .wizard-title', (e) => e.map((x) => x.textContent.trim())), ['Connect to Jellyfin', 'Sign in as an administrator'].map((x) => x), 'setup’s steps are not shown done');
});

await check('the welcome speaks the language chosen at once, in place, and keeps what is chosen in each step', async () => {
  const before = await page.evaluate(() => performance.timeOrigin);
  await page.select('#w-language', 'nb-NO');
  await says('Neste', 'the card in Bokmål');
  eq(await page.evaluate(() => performance.timeOrigin), before, 'choosing a language reloaded the page and lost setup’s steps');
  await page.$$eval('.wizard-step.is-current button', (b) => b[b.length - 1].click());
  await until(() => page.$('#w-date'), 'the date and time step');
  eq(await page.$eval('#w-date', (e) => e.value), 'dd/mm/yyyy', 'the date does not start on the United Kingdom’s');
  eq(await page.$eval('#w-time', (e) => e.value), 'HH:mm', 'the time does not start on the United Kingdom’s');
  await page.select('#w-date', 'yyyy-mm-dd'); await page.select('#w-time', 'h:mm a');
  await page.$$eval('.wizard-step.is-current button', (b) => b[b.length - 1].click());
  // Colours: three radio buttons, each saying what it does, and the page wears the one chosen at once.
  await until(() => page.$('input[name="w-theme"][value="dark"]'), 'the colours step');
  eq(await page.$$eval('.wizard-step.is-current .fui-choice', (e) => e.length), 3, 'light, device and dark');
  eq(await page.$eval('input[name="w-theme"][value="device"]', (e) => e.closest('.fui-choice').querySelector('.fui-choice__help').textContent.length > 10), true, 'a choice without a line saying what it does');
  await page.click('input[name="w-theme"][value="dark"]');
  eq(await page.evaluate(() => document.documentElement.dataset.theme), 'dark', 'the page did not wear the colours chosen at once');
  await page.$$eval('.wizard-step.is-current button', (b) => b[b.length - 1].click());
  await until(() => page.$('.welcome-layout img[src="/assets/welcome/simple.png"]'), 'the layouts, each with a picture');
  await until(() => page.$$eval('.welcome-layout img', (imgs) => imgs.length === 2 && imgs.every((e) => e.complete && e.naturalWidth > 0)), 'both pictures to load');
});

await check('Done lands on the dashboard signed in, in what was chosen, and the wizard is gone for good', async () => {
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle2' }), page.$$eval('.wizard-step.is-current button', (b) => b[b.length - 1].click())]);
  await until(async () => (await page.evaluate(() => location.pathname)) === '/' && !(await page.$('#jf-url')), 'the dashboard');
  eq(await page.evaluate(() => ['finstats.language', 'finstats.dateFormat', 'finstats.timeFormat', 'finstats.theme', 'finstats.layout'].map((k) => localStorage.getItem(k))),
    ['nb-NO', 'yyyy-mm-dd', 'h:mm a', 'dark', null], 'the choices were not kept');
  eq(await page.evaluate(async () => (await (await fetch('/api/auth/me')).json()).user.welcomed), true, 'the server does not know the owner was welcomed');
  eq((await (await fetch(`${BASE}/api/status`)).json()).configured, true, 'not set up after the wizard');
  const cookie = (await page.cookies()).find((c) => c.name === 'finstats_session');
  assert(cookie && cookie.httpOnly, 'not signed in with finstats\' own cookie');
  await page.goto(`${BASE}/setup`, { waitUntil: 'networkidle2' });
  await until(async () => (await page.evaluate(() => location.pathname)) !== '/setup', 'the wizard to send a set-up install away');
  eq(errors, [], 'the page threw');
});

await browser.close();
finish();
