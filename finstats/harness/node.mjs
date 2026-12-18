// The UI's pure modules in node: `await load('lib/when')` is ui/src/lib/when.ts, bundled as the app is (React is Preact,
// the @/ names are ui/tsconfig.json's) and imported. Several at once share what they share: `load('lib/i18n', 'lib/when')`.
import path from 'node:path';
import { createRequire } from 'node:module';
import { ROOT } from '../checks/root.mjs';

const ui = path.join(ROOT, 'ui');

/** The exports of all the modules named (`lib/…`, `recap/…`, `components/ui/…`), in one object. */
export async function load(...modules) {
  return run(modules.map((m) => `export * from '@/${m}';`).join('\n'));
}

/** A little TSX of a check's own, with what it imports: its exports. */
export async function run(contents) {
  const { build } = createRequire(path.join(ui, 'package.json'))('esbuild');
  const { outputFiles: [{ text }] } = await build({
    stdin: { contents, resolveDir: ui, loader: 'tsx' },
    absWorkingDir: ui,
    tsconfig: path.join(ui, 'tsconfig.json'),
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    preserveSymlinks: true,
    logLevel: 'error',
    alias: { react: 'preact/compat', 'react/jsx-runtime': 'preact/jsx-runtime', 'react-dom': 'preact/compat', 'react-dom/client': 'preact/compat/client' },
  });
  return import(`data:text/javascript,${encodeURIComponent(text)}`);
}
