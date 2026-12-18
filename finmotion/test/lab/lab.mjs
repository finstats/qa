// A real browser for the tests: a page with FinUI's real components wearing FinMotion, bundled once with Preact under
// React's name (as FinStats and the sites are) and once with React itself. Each test runs a function in that page.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../../finmotion.mjs';

export const DIR = ROOT;
export const FINUI = path.resolve(process.env.FINUI_DIR || path.join(DIR, '../finui'));
export const BROWSER = process.env.QA_BROWSER || '/usr/bin/brave-origin';

const from = (dir, name) => import(pathToFileURL(createRequire(path.join(dir, 'package.json')).resolve(name)));
export async function puppeteer() {
  for (const dir of [path.resolve(import.meta.dirname, '../..'), path.resolve(import.meta.dirname, '../../../finstats'), path.join(path.dirname(ROOT), 'finstats/qa')]) {
    try { return (await from(dir, 'puppeteer-core')).default; } catch { /* not there */ }
  }
  throw new Error('puppeteer-core is in neither qa/ nor ../finstats/qa: npm install it in one of them');
}

const registry = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'registry.json'), 'utf8'));
const finui = registry(FINUI);
const listed = (reg) => [...reg.foundation, ...(reg.parts || []).flatMap((p) => p.files), ...reg.components.flatMap((c) => c.files)];
const styles = (dir) => listed(registry(dir)).filter((f) => f.endsWith('.css')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');

/** What stands in React's place, and React in its own. */
export const REACTS = {
  preact: { react: 'preact/compat', 'react-dom': 'preact/compat' },
  react: { react: path.join(DIR, 'node_modules/react'), 'react-dom': path.join(DIR, 'node_modules/react-dom') },
};

async function bundle(which) {
  const esbuild = await from(DIR, 'esbuild');
  // The components FinMotion has a part for; what they are made of comes with them.
  const worn = registry(DIR).parts.map((p) => p.finui);
  const components = finui.components.filter((c) => worn.includes(c.name)).flatMap((c) => c.files).filter((f) => f.endsWith('.tsx'));
  const all = {
    name: 'finui',
    setup(b) {
      b.onResolve({ filter: /^lab:finui$/ }, () => ({ path: 'finui', namespace: 'lab' }));
      b.onLoad({ filter: /.*/, namespace: 'lab' }, () => ({
        contents: components.map((f) => `export * from ${JSON.stringify(path.join(FINUI, f))};`).join('\n'),
        resolveDir: DIR,
      }));
    },
  };
  const { outputFiles } = await (esbuild.default ?? esbuild).build({
    entryPoints: [new URL('page.tsx', import.meta.url).pathname],
    bundle: true,
    write: false,
    format: 'esm',
    absWorkingDir: DIR,
    tsconfigRaw: { compilerOptions: { jsx: 'react-jsx', paths: { '@/components/motion/*': [path.join(DIR, 'components/motion/*')] } } },
    alias: REACTS[which],
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [all],
    logLevel: 'silent',
  });
  return outputFiles[0].text;
}

/** Serves `files` (a path → [type, body]), and FinUI's fonts, on whichever port is free. */
function serve(files) {
  const server = http.createServer((req, res) => {
    const font = path.join(FINUI, 'fonts', path.basename(req.url));
    const isFont = req.url.includes('/fonts/') && fs.existsSync(font);
    const [type, body] = files[req.url] ?? (isFont ? ['font/woff2', fs.readFileSync(font)] : []);
    res.writeHead(type ? 200 : 404, type && { 'content-type': type });
    res.end(body);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/** Opens the page with one of REACTS. `run(fn, …args)` runs `fn` in it, where `lab` is, and throws what the page
 *  complained of. */
export async function open(which, { width = 1200, height = 900 } = {}) {
  const html = '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/page.css"><body><script type="module" src="/page.js"></script>';
  const server = await serve({
    '/': ['text/html', html],
    '/page.js': ['text/javascript', await bundle(which)],
    '/page.css': ['text/css', `${styles(FINUI)}\n${styles(DIR)}`],
  });
  const browser = await (await puppeteer()).launch({ executablePath: BROWSER, headless: true, args: ['--no-sandbox'], defaultViewport: { width, height } });
  const page = await browser.newPage();
  const reduced = (on) => page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: on ? 'reduce' : 'no-preference' }]);
  await reduced(false);
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => !!window.lab, { timeout: 10_000 });

  const run = async (fn, ...args) => {
    try {
      const answer = await page.evaluate(fn, ...args);
      const errors = await page.evaluate(() => window.lab.errors.splice(0));
      if (errors.length) throw new Error(`the page complained: ${errors.join('\n')}`);
      return answer;
    } finally {
      await page.evaluate(() => { window.lab.clear(); window.lab.errors.length = 0; });
    }
  };
  const close = async () => {
    await browser.close();
    server.closeAllConnections();
    server.close();
  };
  return { page, run, reduced, close };
}
