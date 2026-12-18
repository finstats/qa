// The web UI with the checks' own entry (qa.tsx) beside the app's, in .cache/harness/js: ui/build.mjs itself, run with one
// entry more, so a check looks at components built exactly as the shipped ones are. Usage: node qa/harness/build.mjs
//
// With QA_JS_COVERAGE set (the coverage stage) it is .cache/coverage/js instead, unminified and with source maps beside it,
// which every page of the browser stage is then handed: what ran is told by the line of ui/src it is (covered.mjs).
import path from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../checks/root.mjs';

const QA = path.resolve(import.meta.dirname, '..');
const coverage = !!process.env.QA_JS_COVERAGE;
const real = createRequire(path.join(ROOT, 'ui/package.json')).resolve('esbuild');
// The path the suite was reached by, as build.mjs keeps links as links: qa/ may be one from another checkout.
const entry = path.join(ROOT, 'qa/harness/qa.tsx');
const withQa = `import esbuild from ${JSON.stringify(pathToFileURL(real).href)};
export const build = (o) => esbuild.build({ ...o, ...${coverage ? "{ minify: false, sourcemap: 'external' }" : '{}'}, ...(o.splitting && { entryPoints: { ...o.entryPoints, qa: ${JSON.stringify(entry)} } }) });
export const context = esbuild.context;`;
registerHooks({
  resolve: (to, ctx, next) => (to === 'esbuild' && ctx.parentURL?.endsWith('/ui/build.mjs') ? { url: 'qa:esbuild', shortCircuit: true, format: 'module' } : next(to, ctx)),
  load: (url, ctx, next) => (url === 'qa:esbuild' ? { source: withQa, format: 'module', shortCircuit: true } : next(url, ctx)),
});
process.env.OUT = path.join(QA, '.cache', coverage ? 'coverage/js' : 'harness/js');
await import(pathToFileURL(path.join(ROOT, 'ui/build.mjs')).href);
